use codingagentlib::result_judge::normalize_judgment;
use codingagentlib::{create_agent, CoreOptions, JudgeErrorPolicy, JudgeMode, RunOptions};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
fn candidate(request: &Value) -> Value {
    json!({"sessionId":request["sessionId"],"step":request["step"],"status":"done","action":null,"plan":"Summarize observed results","summary":format!("Summary {}",request["step"])})
}
#[test]
fn repairs_receive_feedback_and_judge_calls_consume_budget() -> codingagentlib::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let mut options = CoreOptions::new(|request, _| {
        if request["step"] == 2 {
            assert!(request["context"]
                .as_array()
                .unwrap()
                .iter()
                .any(|x| x["provider"] == "result_judge" && x["judgment"]["verdict"] == "revise"));
        }
        Ok(candidate(request))
    });
    options.result_judge = Some(Box::new(move |request, _| {
        assert_eq!(request["purpose"], "result_judgment");
        Ok(
            json!({"verdict":if seen.fetch_add(1,Ordering::SeqCst)==0 {"revise"}else{"pass"},"summary":"Reviewed","score":0.9}),
        )
    }));
    let mut agent = create_agent(options)?;
    let result = agent.run(
        "Produce an evidence-reviewed answer",
        &RunOptions::default(),
    )?;
    assert_eq!(result["status"], "complete");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(result["judgment"]["verdict"], "pass");
    assert_eq!(result["usage"]["modelCalls"], 4);
    Ok(())
}
#[test]
fn veto_is_never_bypassed_at_repair_limit() -> codingagentlib::Result<()> {
    let mut options = CoreOptions::new(|r, _| Ok(candidate(r)));
    options.max_judge_retries = 0;
    options.result_judge = Some(Box::new(|_, _| {
        Ok(json!({"verdict":"revise","summary":"Missing evidence"}))
    }));
    let mut agent = create_agent(options)?;
    let result = agent.run("Do not claim success", &RunOptions::default())?;
    assert_eq!(result["status"], "paused");
    assert_eq!(result["reason"], "result_judge_rejected");
    Ok(())
}
#[test]
fn configured_errors_fail_closed_unless_host_explicitly_allows() -> codingagentlib::Result<()> {
    for policy in [JudgeErrorPolicy::Fail, JudgeErrorPolicy::Allow] {
        let mut options = CoreOptions::new(|r, _| Ok(candidate(r)));
        options.max_judge_retries = 0;
        options.judge_on_error = policy;
        options.result_judge = Some(Box::new(|_, _| Err("private provider detail".into())));
        let mut agent = create_agent(options)?;
        let result = agent.run("Review errors", &RunOptions::default())?;
        assert_eq!(
            result["status"],
            if policy == JudgeErrorPolicy::Allow {
                "complete"
            } else {
                "paused"
            }
        );
        assert!(!agent
            .snapshot()
            .to_string()
            .contains("private provider detail"));
    }
    Ok(())
}
#[test]
fn cancellation_and_model_limit_do_not_complete() -> codingagentlib::Result<()> {
    let mut options = CoreOptions::new(|r, _| Ok(candidate(r)));
    options.result_judge = Some(Box::new(|_, cancel| {
        cancel.cancel();
        Ok(json!({"verdict":"pass"}))
    }));
    assert_eq!(
        create_agent(options)?.run("Cancel", &RunOptions::default())?["reason"],
        "cancelled"
    );
    let mut options = CoreOptions::new(|r, _| Ok(candidate(r)));
    options.budgets = json!({"modelCalls":1});
    options.result_judge = Some(Box::new(|_, _| panic!("Judge cannot exceed model budget")));
    assert_eq!(
        create_agent(options)?.run("Budget", &RunOptions::default())?["reason"],
        "model_budget"
    );
    Ok(())
}
#[test]
fn contradictory_judgments_and_missing_callbacks_are_rejected() {
    let value = normalize_judgment(
        &json!({"verdict":"pass","criteria":[{"name":"checks","passed":false}]}),
    )
    .unwrap();
    assert_eq!(value["verdict"], "revise");
    assert!(normalize_judgment(&json!({"verdict":"pass","criteria":[{}]})).is_err());
    let mut options = CoreOptions::new(|r, _| Ok(candidate(r)));
    options.judge_mode = JudgeMode::Complete;
    assert!(create_agent(options).is_err());
}
#[test]
fn decision_gate_repeated_veto_never_executes_or_completes() -> codingagentlib::Result<()> {
    for verdict in [
        json!({"approve":false}),
        json!({"approve":"true"}),
        json!({}),
    ] {
        let mut options = CoreOptions::new(|r, _| Ok(candidate(r)));
        options.decision_mode = codingagentlib::DecisionMode::Gate;
        options.decision_model = Some(Box::new(move |_, _| Ok(verdict.clone())));
        let result = create_agent(options)?.run("Do not bypass veto", &RunOptions::default())?;
        assert_eq!(result["status"], "paused");
        assert_eq!(result["reason"], "decision_gate_rejected");
    }
    Ok(())
}

#[test]
fn oversized_reviewer_response_cannot_complete() -> codingagentlib::Result<()> {
    let mut options = CoreOptions::new(|r, _| Ok(candidate(r)));
    options.budgets = json!({"responseBytes":2048});
    options.max_judge_retries = 0;
    options.result_judge = Some(Box::new(|_, _| {
        Ok(json!({"verdict":"pass","summary":"x".repeat(4096)}))
    }));
    let result = create_agent(options)?.run("Bound judge output", &RunOptions::default())?;
    assert_eq!(result["status"], "paused");
    assert_eq!(result["reason"], "result_judge_rejected");
    Ok(())
}
