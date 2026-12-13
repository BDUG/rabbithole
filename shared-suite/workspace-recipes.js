(function () {
  "use strict";
  const recipes = {
    "markiX": [
      [
        "Improve the document",
          "Improve clarity and structure in the current Markdown/RST format. Preserve custom " +
          "directives, code, references and unrelated source. Propose reviewed edits."
      ],
      [
        "Extend a section",
          "Extend the selected section with clear examples and next steps. Preserve existing " +
          "markup and do not invent verified facts."
      ],
      [
        "Review source fidelity",
          "Review the document for unclear structure and markup concerns. Answer without " +
          "edits and distinguish suggestions from executed validation."
      ]
    ],
    "formiX": [
      [
        "Explain the formula",
          "Explain the selected formula, define its variables and units, and identify " +
          "assumptions. Answer without edits."
      ],
      [
        "Extend the notebook",
          "Add related formulas and concise explanatory notes using native base/AMS TeX. " +
          "Preserve existing formula IDs and unrelated content."
      ],
      [
        "Review notation",
          "Review notation, assumptions and dimensional consistency. Propose focused " +
          "corrections without claiming an executed calculation or mathematical proof."
      ]
    ],
    "muxiX": [
      [
        "Plan an agent task",
          "Turn the goal into a bounded task definition with a clear result and verification " +
          "steps. Do not start a local agent or process."
      ],
      [
        "Review the queue",
          "Inspect queued and completed tasks for missing permissions, unclear goals, unsafe " +
          "tool access and absent evidence."
      ],
      [
        "Design a task team",
          "Suggest personas, skills, model routing and tool permissions for the task, " +
          "keeping each task independently reviewable."
      ]
    ],
    "cncfiX": [
      [
        "Review maturity balance",
          "Review the CNCF landscape for maturity balance (graduated, incubating, sandbox), " +
          "missing foundational layers, and duplicated responsibilities. Answer without " +
          "edits."
      ],
      [
        "Add cloud native stack",
          "Extend the landscape with the requested cloud native components in matching " +
          "categories and subcategories. Preserve existing item IDs and settings."
      ],
      [
        "Prepare CNCF YAML handoff",
          "Check whether category/subcategory hierarchy, URLs, and maturity fields are ready " +
          "for CNCF landscape.yml export. Propose focused fixes for review."
      ]
    ],
    "colabriX": [
      [
        "Synthesize ideas",
          "Review all notes and comments. Propose a clustered board with clear themes and " +
          "action items, preserving original ideas and IDs."
      ],
      [
        "Prepare workshop",
          "Create a facilitated workshop layout with separate frames for goals, discovery, " +
          "ideas and next steps. Use readable editable notes and preserve existing work."
      ]
    ],
    "designiX": [
      [
        "Design a campaign",
          "Create coordinated editable campaign pages using this brand kit, a clear " +
          "hierarchy and the existing image assets. Preserve unrelated content."
      ],
      [
        "Review readability",
          "Review typography, contrast, clipped text and spacing. Propose focused " +
          "corrections and suggest checks without claiming execution."
      ],
      [
        "Prepare design handoff",
          "Prepare the design for SVG, raster and PDF export. Explain format tradeoffs and " +
          "preserve complete editable project content."
      ]
    ],
    "graphiX": [
      [
        "Polish vector design",
          "Review this SVG for alignment, contrast, spacing, grouping and legible " +
          "typography. Propose a focused polish pass preserving unrelated objects and IDs."
      ],
      [
        "Create icon family",
          "Extend this SVG with a coordinated set of three editable icons using a consistent " +
          "stroke, palette and visual scale. State what each icon represents."
      ],
      [
        "Prepare reusable SVG",
          "Review the SVG for reusable groups, viewBox sizing, text readability and export " +
          "compatibility. Preserve internal references and produce a complete clean drawing " +
          "proposal."
      ]
    ],
    "mergiX": [
      [
        "Semantic comparison",
          "Compare checked text files semantically. Explain behavior changes and " +
          "compatibility implications, with proposal:null."
      ],
      [
        "AI merge review",
          "Propose merged results for checked text paths while preserving all input " +
          "snapshots. Explain conflicts and assumptions."
      ],
      [
        "Verification handoff",
          "Describe useful verification for the selected merged results. Do not claim to run " +
          "commands or write source files."
      ]
    ],
    "textiX": [
      [
        "Editorial review",
          "Review this document for structure, clarity, duplicated ideas and unsupported " +
          "claims. Suggest prioritized improvements and ask about missing facts before " +
          "rewriting."
      ],
      [
        "Restructure document",
          "Propose a complete revised document with meaningful headings, a concise summary, " +
          "lists and a table where useful. Preserve facts, links and embedded images."
      ],
      [
        "Prepare Word handoff",
          "Prepare this document for DOCX interchange using semantic headings, paragraphs, " +
          "supported formatting, simple tables and embedded images. Identify layout features " +
          "that may not survive Word import/export."
      ]
    ],
    "sheetiX": [
      [
        "Audit formulas",
          "Review workbook formulas, references, inconsistent units, empty inputs and data " +
          "quality. Explain expected outputs for representative cells without claiming to " +
          "run calculations."
      ],
      [
        "Add dashboard sheet",
          "Extend the existing workbook with a compact summary sheet using only supported " +
          "formulas and references. Preserve all existing sheets, IDs and cells. State " +
          "assumptions."
      ],
      [
        "Prepare XLSX exchange",
          "Review this workbook for XLSX/CSV export. Explain formula, style and multi-sheet " +
          "differences, identify unsafe assumptions, and propose compatible fixes."
      ]
    ],
    "codeiX": [
      [
        "Review code",
          "Review the supplied project for correctness, accessibility, error handling and " +
          "missing checks. Prioritize findings and reference file paths. Do not claim to " +
          "execute code."
      ],
      [
        "Implement with checks",
          "Implement the requested feature with small reviewable file changes, preserving " +
          "unrelated code. Include acceptance criteria and commands I can run to verify the " +
          "result."
      ],
      [
        "Prepare project handoff",
          "Review project files for clear entry points, setup instructions, portable paths " +
          "and dependency documentation. Propose README and implementation fixes as " +
          "reviewable file changes."
      ]
    ],
    "automatextiX": [
      [
        "Audit workflow data",
          "Review every workflow edge and step input/output mapping. Explain missing inputs, " +
          "unsafe overwrite behavior, AI iteration boundaries and error propagation. Do not " +
          "execute anything."
      ],
      [
        "Build file pipeline",
          "Extend this workflow with a virtual-disk read, a transformation or AI step, and a " +
          "write-back using explicit data mappings. Preserve existing steps, avoid " +
          "unrequested OS commands and disable overwrites by default."
      ],
      [
        "Prepare reusable workflow",
          "Prepare this workflow for JSON export and reuse. Make inputs and assumptions " +
          "clear, preserve IDs and acyclicity, and explain required relay, web and workspace " +
          "configuration."
      ]
    ],
    "reportiX": [
      [
        "Audit evidence",
          "Review the current report against supplied source excerpts. Identify unsupported " +
          "statements, inconsistent citations, stale evidence and missing comparisons. Do " +
          "not invent sources or browse."
      ],
      [
        "Extend sourced report",
          "Extend the report with a concise executive summary, evidence-based comparison " +
          "table and clear limitations. Cite supplied source IDs for factual content and " +
          "chart data. Return only a supported report proposal."
      ],
      [
        "Prepare report handoff",
          "Review this research for HTML/PDF publication: source provenance, " +
          "claim-to-citation coverage, figure captions, accessible wording and explicit " +
          "evidence gaps. Propose supported changes without inventing data."
      ]
    ],
    "presentiX": [
      [
        "Improve story arc",
          "Review this presentation for a clear audience, narrative, visual hierarchy, slide " +
          "density and an actionable closing. Propose focused improvements and concise " +
          "speaker notes."
      ],
      [
        "Add visual explanation",
          "Extend the deck with an editable visual explanation using supported shapes, text " +
          "and existing images. Keep the style consistent and preserve unrelated slides."
      ],
      [
        "Prepare PPTx handoff",
          "Review this deck for PPTX interchange, readable font sizes, spacing, notes and " +
          "unsupported layout assumptions. Propose a complete compatible deck while " +
          "retaining existing assets."
      ]
    ],
    "sketchiX": [
      [
        "Improve diagram clarity",
          "Review diagram semantics, labels, connection directions, spacing and routing. " +
          "Propose a focused layout and clarity pass while preserving unrelated IDs and " +
          "references."
      ],
      [
        "Extend diagram",
          "Extend the current diagram with the process or system I describe next. Use " +
          "supported UML or flowchart shapes and meaningful labeled edges. Ask about " +
          "ambiguous relationships."
      ],
      [
        "Prepare diagram exchange",
          "Review this diagram for draw.io, SVG, PlantUML, PPTX and Visio interchange. " +
          "Explain format losses and propose compatible shapes, labels and connection " +
          "routing."
      ]
    ],
    "mindiX": [
      [
        "Find planning gaps",
          "Review this mind map for missing branches, duplicate topics, unclear actions and " +
          "weak relationships. Suggest a prioritized expansion while preserving the existing " +
          "hierarchy."
      ],
      [
        "Turn ideas into actions",
          "Extend relevant topics with practical next actions, owner placeholders, notes and " +
          "reasonable priorities. Preserve images, relationship styles and existing IDs; " +
          "label assumptions."
      ],
      [
        "Prepare map handoff",
          "Review the map for an editable draw.io/PPTX handoff: clear topic labels, useful " +
          "notes and task markers, meaningful relationships and contained branches. Propose " +
          "focused improvements."
      ]
    ],
    "projectiX": [
      [
        "Audit project risks",
          "Review tasks, milestones, dependencies, estimates, progress and ownership. " +
          "Explain critical risks and scheduling assumptions using the supplied computed " +
          "schedule. Do not invent resource availability."
      ],
      [
        "Extend work breakdown",
          "Extend the plan with the work I describe next using explicit leaf dependencies, " +
          "reasonable whole working-day durations and milestones. Preserve unrelated tasks " +
          "and explain estimates."
      ],
      [
        "Prepare schedule exchange",
          "Review this project for Microsoft Project XML/XLSX handoff. Identify calendar, " +
          "summary-task, dependency-type or resource-leveling assumptions. Propose " +
          "compatible corrections without changing verified facts."
      ]
    ],
    "vidiX": [
      [
        "Review motion timing",
          "Review layer order, clip timing, video trim/speed bounds, text readability and " +
          "fades using timeline and media metadata. You cannot see or hear source media. " +
          "Propose focused changes only."
      ],
      [
        "Create title sequence",
          "Create an editable animated title sequence with clear text, a coordinated " +
          "palette, simple shapes, movement and fades. Preserve existing media references; " +
          "do not invent or fetch source assets."
      ],
      [
        "Prepare animation export",
          "Review this timeline for GIF, SVG and browser video export. Check the 300-frame " +
          "GIF limit, duration, source bounds, SVG poster-frame behavior and silent-video " +
          "constraints. Explain tradeoffs and propose compatible timing changes."
      ]
    ],
  };
  recipes["sketchiX sketch editor"] = [
    [
      "Review sketch readability",
        "Review this freehand sketch for clear annotations, consistent strokes, legibility " +
        "and visual hierarchy. Preserve existing strokes and use only supported sketch " +
        "objects."
    ],
    [
      "Extend freehand sketch",
        "Extend this sketch with the idea I describe next using supported strokes, lines " +
        "and annotations. Preserve existing IDs and unrelated objects; do not return a " +
        "diagram document."
    ],
    [
      "Prepare sketch handoff",
        "Prepare this sketch for its native JSON/SVG interchange. Propose focused geometry " +
        "and annotation improvements while preserving its sketch document kind."
    ]
  ];
  recipes["sketchiX shape editor"] = [
    [
      "Review vector geometry",
        "Review this custom vector shape for symmetry, control-point placement, " +
        "proportions and consistent stroke/fill. Preserve the shape document kind and " +
        "existing IDs."
    ],
    [
      "Extend reusable shape",
        "Extend this reusable vector shape using supported geometry and editable control " +
        "points. Preserve unrelated objects and keep it suitable for the shape library."
    ],
    [
      "Prepare shape handoff",
        "Review this shape for native JSON/SVG interchange and library reuse. Propose " +
        "clean geometry, readable proportions and compatible stroke/fill values."
    ]
  ];
  window.SuiteWorkspaceRecipes = recipes;
})();
