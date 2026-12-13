/* Native editor bridge: no project replacement without validation and stale-edit checks. */
(function (root) {
  "use strict";

  const copy = (value) => JSON.parse(JSON.stringify(value));

  function create({ native, tool, api, context, archive, getState, getSession, review }) {
    const receipts = new Map();
    let undo = null;

    function snapshot() {
      if (native) return copy(native.snapshot());
      if (root.CodeixProject?.aiSnapshot) {
        return root.CodeixProject.aiSnapshot(project);
      }
      return copy(project);
    }

    const signature = () => JSON.stringify(snapshot());

    async function apply(value) {
      if (native) {
        await native.apply(value);
        return;
      }

      const merged = root.CodeixProject?.aiMerge
        ? root.CodeixProject.aiMerge(project, value)
        : value;
      checkpoint();
      project = merged;
      active = project.files.some((file) => file.path === active)
        ? active
        : project.files[0]?.path || null;
      tabs = tabs.filter((path) => project.files.some((file) => file.path === path));
      if (active && !tabs.includes(active)) tabs.push(active);
      save();
      render();
    }

    async function settle(callId, pending, signal) {
      const state = getState();
      const session = getSession();
      let result;
      let failure = null;

      try {
        if (signal?.aborted) throw new DOMException("Agent stopped.", "AbortError");

        if (pending.tool === "apply_project" && !receipts.has(callId)) {
          if (SuiteCodingAgentLoop.revision(state.events) !== pending.userRevision) {
            throw Error("New instructions superseded the pending project edit; refresh and replan.");
          }
          if (!state.permissions.applyProject || !state.permissions.allowEdits) {
            throw Error("Current-project editing is disabled.");
          }

          const baseline = JSON.stringify(
            state.context?.document ?? state.context?.project,
          );
          const before = snapshot();
          if (signature() !== baseline) {
            throw Error(
              "Current project changed since its snapshot. Use read_current_project and adapt to the latest edits.",
            );
          }
          if (pending.args.expectedSnapshot !== state.contextArchive?.snapshot) {
            throw Error("Stale project snapshot; use read_current_project.");
          }

          let next;
          if (native) {
            if (native.isBusy?.()) {
              throw Error("Finish the editor operation before applying a project edit.");
            }
            if (!pending.args.document) {
              throw Error("Provide the complete native document.");
            }
            next = await native.validate(copy(pending.args.document), copy(before));
          } else {
            if (pending.args.changes) {
              root.CodeixProject.aiChanges?.(project, pending.args.changes);
            }
            next = pending.args.changes
              ? root.CodeixProject.candidate(before, pending.args.changes)
              : root.CodeixProject.validate(pending.args.document);
          }

          if (signature() !== baseline) {
            throw Error("Current project changed while validating; refresh before applying.");
          }
          if (native?.beforeApply && await native.beforeApply(next, before) === false) {
            throw Error("Project edit cancelled.");
          }

          if (state.permissions.reviewProjectEdits !== false) {
            if (!review) throw Error("Project review is unavailable; no changes applied.");
            if (await review({ before, next, tool, signal }) === false) {
              throw Error("Project takeover rejected by the user.");
            }

            const latest = await api(
              { op: "events", session: session.id, after: -1 },
              signal,
            );
            if (
              latest.status !== "running" ||
              SuiteCodingAgentLoop.revision(latest.events) !== pending.userRevision
            ) {
              throw Error(
                "New instructions or cancellation superseded this reviewed project edit; refresh and replan.",
              );
            }
          }

          if (signal?.aborted) throw new DOMException("Agent stopped.", "AbortError");
          if (signature() !== baseline) {
            throw Error("Current project changed before application; refresh first.");
          }
          if (native?.isBusy?.()) {
            throw Error("Finish the editor operation before applying a project edit.");
          }

          await apply(next);
          receipts.set(callId, true);
          try {
            sessionStorage.setItem(
              "suite-project-applied:" + session.id + ":" + callId,
              "1",
            );
          } catch {}
          undo = { before, after: signature() };
        }

        state.context = context();
        state.contextArchive = await archive(
          state.context,
          receipts.has(callId) ? undefined : signal,
        );
        result = {
          source: "browser editor",
          tool,
          snapshot: state.contextArchive.snapshot,
          status: pending.tool === "apply_project" ? "applied" : "read",
          validated: pending.tool === "apply_project",
          undoAvailable: !!undo,
        };
      } catch (error) {
        failure = error?.message || String(error) || "Project operation failed.";
      }

      return api({
        op: "project_finish",
        session: session.id,
        callId,
        ...(failure ? { error: failure } : { result }),
      });
    }

    async function act(action, meta) {
      const session = getSession();
      const value = await api(
        {
          op: "project_begin",
          session: session.id,
          currentTool: tool,
          tool: action.tool,
          args: action.args,
          checks: action.checks,
          taskId: action.taskId,
          callId: meta.callId,
          expectedUserRevision: meta.userRevision,
        },
        meta.signal,
      );
      if (value.complete) return value.complete;
      if (value.steeringChanged) return value;
      return settle(meta.callId, value.pending, meta.signal);
    }

    async function recover(callId, pending, signal) {
      try {
        if (
          sessionStorage.getItem(
            "suite-project-applied:" + getSession().id + ":" + callId,
          )
        ) {
          receipts.set(callId, true);
        }
      } catch {}
      return settle(callId, pending, signal);
    }

    async function revert() {
      if (!undo) throw Error("No direct project edit to undo.");
      if (native?.isBusy?.()) {
        throw Error("Finish the editor operation before undoing the project edit.");
      }
      if (signature() !== undo.after) {
        throw Error(
          "The project changed after the agent edit; use the editor history to preserve newer work.",
        );
      }

      if (native?.restore) await native.restore(copy(undo.before));
      else await apply(copy(undo.before));
      undo = null;
    }

    async function applyFiles(changes) {
      if (native) throw Error("Workspace file synchronization is available in codeiX.");
      root.CodeixProject.aiChanges?.(project, changes);
      const before = snapshot();
      const next = root.CodeixProject.candidate(before, changes);

      if (getSession()?.reviewProjectEdits !== false) {
        if (!review) throw Error("Project review is unavailable; no changes applied.");
        if (await review({ before, next, tool }) === false) {
          throw Error("Project takeover rejected by the user.");
        }
      }
      if (signature() !== JSON.stringify(before)) {
        throw Error("The project changed during review; refresh and retry.");
      }

      await apply(next);
      undo = { before, after: signature() };
    }

    return {
      act,
      recover,
      revert,
      applyFiles,
      canUndo: () => !!undo,
    };
  }

  root.SuiteAgentProject = { create };
})(window);
