/* Shared prompt guidance; fragments are editable drafts and never send a request. */
(function () {
  "use strict";

  const common = [
    [
      "Preserve existing work",
      "Preserve unrelated content, stable IDs, references and existing functionality. Make only the requested changes.",
    ],
    [
      "Return usable changes",
      "Provide concrete, usable edits in this tool’s supported proposal format, following the supplied schemas. Explain the changes and verification steps.",
    ],
    [
      "Clarify first",
      "If requirements are unclear, ask focused questions with suggested options before proposing changes.",
    ],
    [
      "Refine the proposal",
      "Refine the latest pending proposal using my feedback. Distinguish proposed changes from the actual current content.",
    ],
  ];

  const specific = {
    colabriX: [
      [
        "Cluster ideas",
        "Cluster the current notes into clear labeled frames. Preserve all ideas, IDs, comments and votes, and explain the grouping.",
      ],
      [
        "Run a workshop",
        "Create a practical workshop board for the goal below with editable frames, sticky notes, prompts and next steps. Preserve existing work.",
      ],
      [
        "Create a diagram",
        "Create a readable connected diagram using native shapes and labeled connectors. Preserve unrelated board content.",
      ],
    ],
    designiX: [
      [
        "Create a design",
        "Create an editable, polished graphic for the brief below. Use the existing brand colors and fonts, clear hierarchy, generous spacing and native shapes/text. Preserve unrelated pages and assets.",
      ],
      [
        "Create a campaign",
        "Extend this design with coordinated campaign pages, preserving dimensions, brand identity and existing work. Reuse supplied image assets without inventing image bytes.",
      ],
      [
        "Polish selected layers",
        "Improve the selected layers for alignment, contrast, hierarchy and text readability. Preserve IDs and explain design decisions.",
      ],
    ],
    photiX: [
      [
        "Edit selection",
        "Apply the requested edit only inside the selected area. Preserve the original image and all existing operations. Propose append-only image operations for review.",
      ],
      [
        "Adjust image",
        "Improve brightness and contrast across the whole image using subtle adjustments. Ask before changing the selected scope.",
      ],
    ],
    vidiX: [
      [
        "Create animation",
        "Create a six-second looping title animation using editable text and shape layers. Use clear colors, smooth movement and subtle fades. Return a complete project proposal.",
      ],
      [
        "Edit timeline",
        "Adjust clip timing, trim, speed, position and fades while preserving unrelated layers and imported asset IDs. Use only supplied media metadata; ask about source content you cannot inspect.",
      ],
    ],
    graphiX: [
      [
        "Extend drawing",
        "Extend this SVG drawing with elements matching its visual style. Preserve existing groups, transforms, IDs and layer order.",
      ],
      [
        "Polish artwork",
        "Improve alignment, spacing, typography and colors while preserving the meaning and existing artwork.",
      ],
    ],
    textiX: [
      [
        "Extend document",
        "Extend this document with useful sections and concrete details that match its purpose and audience. Preserve existing facts and structure.",
      ],
      [
        "Improve writing",
        "Improve clarity, organization, headings and consistency. Preserve meaning and identify assumptions instead of inventing facts.",
      ],
    ],
    sheetiX: [
      [
        "Extend workbook",
        "Extend the workbook with useful columns, formulas or summary sheets. Preserve existing cell values, formulas, sheet names and references unless explicitly requested.",
      ],
      [
        "Check formulas",
        "Check formulas, references and data consistency. Propose corrections and explain how I can verify the results.",
      ],
    ],
    codeiX: [
      [
        "Extend feature",
        "Implement the requested feature in the supplied project. Preserve public interfaces and unrelated files. Return reviewable file changes in the agent protocol.",
      ],
      [
        "Fix a bug",
        "Trace the reported bug using the supplied code. Propose a minimal fix and relevant verification steps. Do not claim to have run tests or commands.",
      ],
    ],
    automatextiX: [
      [
        "Extend workflow",
        "Extend this workflow using supported steps and explicit input/output mappings. Preserve node IDs and existing branches. Keep the workflow acyclic.",
      ],
      [
        "Check data flow",
        "Check step configuration, conditions and downstream data mappings. Propose a corrected workflow without executing it or adding unrequested command execution.",
      ],
    ],
    reportiX: [
      [
        "Extend report",
        "Extend the report using only the supplied sources. Cite supporting source IDs, distinguish evidence from assumptions and state gaps where evidence is missing.",
      ],
      [
        "Improve visuals",
        "Improve the report structure and supported visuals using the available evidence. Do not invent statistics, citations or browsing results.",
      ],
    ],
    presentiX: [
      [
        "Extend presentation",
        "Extend this slide deck with a coherent narrative and useful slides matching its design. Preserve existing slides and assets unless changes are requested.",
      ],
      [
        "Polish slides",
        "Improve slide hierarchy, concise wording, alignment and readability. Preserve factual meaning and avoid overcrowding.",
      ],
    ],
    sketchiX: [
      [
        "Extend diagram",
        "Extend this diagram with supported shapes and meaningful connections. Preserve existing IDs, labels and links.",
      ],
      [
        "Improve layout",
        "Improve diagram spacing, alignment and connection routing while preserving semantics and unrelated elements.",
      ],
    ],
    "sketchiX sketch editor": [
      [
        "Extend sketch",
        "Extend this freehand sketch using supported strokes and annotations. Preserve existing elements, IDs and styling; edit only this sketch.",
      ],
      [
        "Refine strokes",
        "Refine sketch geometry, stroke consistency and annotation placement without changing unrelated objects.",
      ],
    ],
    "sketchiX shape editor": [
      [
        "Extend shape",
        "Extend this vector shape using supported geometry and control points. Preserve existing element IDs and edit only this shape document.",
      ],
      [
        "Refine geometry",
        "Improve symmetry, proportions, control points and stroke consistency while preserving the intended shape.",
      ],
    ],
    mindiX: [
      [
        "Extend mind map",
        "Extend this mind map with useful subtopics, notes and relationships. Preserve existing branches, topic IDs and hierarchy.",
      ],
      [
        "Organize ideas",
        "Improve grouping, labels and topic hierarchy. Identify gaps and propose focused additions without discarding existing ideas.",
      ],
    ],
    projectiX: [
      [
        "Extend project plan",
        "Extend this project plan with concrete tasks, dependencies and milestones. Preserve existing IDs, dates and assignments unless explicitly changed.",
      ],
      [
        "Check schedule",
        "Check dependency order, scheduling conflicts and milestones. Explain assumptions and propose consistent corrections.",
      ],
    ],
  };

  function addStyles() {
    if (document.querySelector("#suite-prompts-style")) return;

    const style = document.createElement("style");
    style.id = "suite-prompts-style";
    style.textContent = `
      .suite-prompts {
        margin: 8px 0;
        color: #685572;
        font: 11px/1.5 system-ui;
      }
      .suite-prompts summary { cursor: pointer; font-weight: 600; }
      .suite-prompts p { margin: 6px 0; font: 10px/1.5 system-ui; }
      .suite-prompt-list {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        max-height: 150px;
        overflow: auto;
        padding: 4px 0;
      }
      .suite-prompt-list button {
        padding: 6px 10px !important;
        border: 1px solid #dcd1e6 !important;
        border-radius: 14px !important;
        background: #f8f4fc !important;
        color: #655077 !important;
        font: 11px system-ui !important;
        text-align: left;
        white-space: normal !important;
        cursor: pointer;
      }
      .suite-prompt-list button:focus-visible {
        outline: 2px solid #7d5fa4;
        outline-offset: 2px;
      }
    `;
    document.head.append(style);
  }

  function createPromptButton(input, label, text) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = text;
    button.onclick = () => {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      const prefix = start > 0 && !/\s/.test(input.value[start - 1])
        ? "\n\n"
        : "";
      const suffix = end < input.value.length && !/\s/.test(input.value[end])
        ? "\n\n"
        : "";

      input.setRangeText(prefix + text + suffix, start, end, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    };
    return button;
  }

  function mount({ tool, input, container }) {
    if (!input || !container || container.querySelector(".suite-prompts")) return;

    addStyles();

    const details = document.createElement("details");
    details.className = "suite-prompts";

    const summary = document.createElement("summary");
    summary.textContent = "Prompt fragments";

    const hint = document.createElement("p");
    hint.textContent = "Add guidance to your message, edit it, then Send. Nothing is sent automatically.";

    const list = document.createElement("div");
    list.className = "suite-prompt-list";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Available prompt fragments");

    for (const [label, text] of [...(specific[tool] || []), ...common]) {
      list.append(createPromptButton(input, label, text));
    }

    details.append(summary, hint, list);
    container.prepend(details);
  }

  window.SuitePromptFragments = { mount };

  const legacyInput = document.querySelector("#chatForm #prompt");
  if (legacyInput) {
    mount({
      tool: "codeiX",
      input: legacyInput,
      container: document.querySelector("#chatForm"),
    });
  }
})();
