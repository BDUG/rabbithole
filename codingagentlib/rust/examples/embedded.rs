use codingagentlib::{EmbeddedAgent, RunOptions, ToolPermission};
use serde_json::json;

fn main() -> codingagentlib::Result<()> {
    let mut agent = EmbeddedAgent::new(json!({"application": "sdk-example"}));
    agent.add_tool(
        "greet",
        "Greet a person; args:{name:string}",
        ToolPermission::Read,
        |args, context| {
            Ok(json!({
                "message": format!("Hello {}", args["name"].as_str().unwrap_or("developer")),
                "callId": context.call_id,
            }))
        },
    )?;
    agent.on_event(|event| {
        println!("{}", event["kind"].as_str().unwrap_or("event"));
        Ok(())
    });

    let result = agent.run("Greet the developer", &RunOptions::default(), |request, _cancel| {
        let done = request["events"]
            .as_array()
            .is_some_and(|events| events.iter().any(|event| event["kind"] == "observation"));
        Ok(json!({
            "sessionId": request["sessionId"],
            "step": request["step"],
            "status": if done { "done" } else { "act" },
            "plan": "Use the registered greeting tool",
            "action": if done { serde_json::Value::Null } else { json!({"tool": "greet", "args": {"name": "developer"}}) },
            "summary": "Greeting observed",
        }))
    })?;

    println!("{}", serde_json::to_string_pretty(&result)?);
    Ok(())
}
