/* One registry for the desktop, app identity and virtual-disk import targets. */
window.SuiteApps = [
  {
    id: "markiX",
    name: "markiX",
    category: "Markdown & reStructuredText",
    description: "Write Markdown and RST visually with source-preserving blocks, split view, " +
      "templates and reviewed AI editing.",
    color: "#8b1e3f",
    imports: [
      ["file", "Markdown / RST / markiX project"],
    ],
  },
  {
    id: "formiX",
    name: "formiX",
    category: "Mathematics & formulas",
    description: "Edit LaTeX formula notebooks with live vector previews, templates, SVG/LaTeX export " +
      "and reviewed AI proposals.",
    color: "#8b1e3f",
    imports: [
      ["file", "Formula notebook / LaTeX / formiX SVG"],
    ],
  },
  {
    id: "muxiX",
    name: "muxiX",
    category: "Agent task multiplexing",
    description: "Configure, explicitly run and review local durable Coding Agent tasks with per-task " +
      "persona, relay profile, tools, skills and permissions.",
    color: "#6446a5",
    imports: [
      ["file", "muxiX task board JSON"],
    ],
  },
  {
    id: "cncfiX",
    name: "cncfiX",
    category: "Cloud native & architecture",
    description: "Build CNCF landscape diagrams with categories, subcategories, maturity levels, " +
      "YAML/SVG export and reviewed AI proposals.",
    color: "#1e5a8a",
    imports: [
      ["file", "CNCF Landscape JSON / YAML / SVG"],
    ],
  },
  {
    id: "mergiX",
    name: "mergiX",
    category: "Compare & merge",
    description: "Compare files and folders, resolve three-way merge hunks and review semantic AI " +
      "comparisons and merges.",
    color: "#8b1e3f",
    imports: [
      ["project-file", "mergiX comparison / draft JSON"],
      ["left-files", "Left files"],
      ["left-folder", "Left folder"],
      ["right-files", "Right files"],
      ["right-folder", "Right folder"],
      ["base-files", "Base files"],
      ["base-folder", "Base folder"],
    ],
  },
  {
    id: "shelliX",
    name: "shelliX",
    category: "AI shell",
    description: "Run workspace commands, inspect output and work toward a goal with AI chat.",
    color: "#24584c",
    imports: [],
  },
  {
    id: "colabriX",
    name: "colabriX",
    category: "Collaborative whiteboard",
    description: "Brainstorm with sticky notes, diagrams, frames, workshops and AI on local boards " +
      "with master-led PC collaboration.",
    color: "#3f6f98",
    imports: [
      ["file", "Whiteboard project JSON"],
      ["imageFile", "Board images / SVG"],
    ],
  },
  {
    id: "designiX",
    name: "designiX",
    category: "Graphic design",
    description: "Create multi-page posters, social graphics and branded layouts with templates, " +
      "layers and AI.",
    color: "#8b1e3f",
    imports: [
      ["file", "Design project JSON"],
      ["mediaFile", "Images / SVG"],
      ["brandFile", "Brand kit"],
      ["replaceFile", "Replace selected image"],
    ],
  },
  {
    id: "photiX",
    name: "photiX",
    category: "Image editing",
    description: "Edit whole images or selected areas with AI-guided effects, captions and color " +
      "adjustments.",
    color: "#783b4a",
    imports: [
      ["file", "Images / photiX project JSON"],
    ],
  },
  {
    id: "vidiX",
    name: "vidiX",
    category: "Video & motion",
    description: "Edit video clips, animate layers and export GIF, SVG and video.",
    color: "#ad6f9c",
    imports: [
      ["file", "vidiX project JSON"],
      ["mediaFiles", "Video, GIF, SVG and image assets"],
    ],
  },
  {
    id: "graphiX",
    name: "graphiX",
    category: "Vector graphics",
    description: "Draw precise SVG artwork with shapes and layers.",
    color: "#b35a9d",
    imports: [
      ["file", "SVG drawing"],
    ],
  },
  {
    id: "textiX",
    name: "textiX",
    category: "Documents",
    description: "Write, format and polish documents with AI.",
    color: "#587fca",
    imports: [
      ["file", "Document (DOCX, HTML, Markdown or text)"],
      ["imageFile", "Insert image"],
    ],
  },
  {
    id: "sheetiX",
    name: "sheetiX",
    category: "Spreadsheets",
    description: "Organize data, calculate formulas and exchange XLSX.",
    color: "#328c77",
    imports: [
      ["file", "Workbook (XLSX, CSV, TSV or JSON)"],
    ],
  },
  {
    id: "codeiX",
    name: "codeiX",
    category: "Code & agents",
    description: "Edit projects and review agent-proposed changes.",
    color: "#6875d0",
    imports: [
      ["projectFile", "Project ZIP / JSON"],
      ["files", "Source files"],
      ["folder", "Source folder"],
    ],
  },
  {
    id: "automatextiX",
    name: "automatextiX",
    category: "Automation",
    description: "Connect steps and build visual workflows.",
    color: "#ba7367",
    imports: [
      ["file", "Workflow JSON"],
    ],
  },
  {
    id: "reportiX",
    name: "reportiX",
    category: "Research & reports",
    description: "Research sources and compile cited visual reports.",
    color: "#568ca2",
    imports: [
      ["file", "Complete research JSON"],
    ],
  },
  {
    id: "presentiX",
    name: "presentiX",
    category: "Presentations",
    description: "Create slide decks and exchange PPTx files.",
    color: "#bf7150",
    imports: [
      ["file", "Presentation PPTX / JSON"],
      ["image", "Insert image"],
    ],
  },
  {
    id: "sketchiX",
    name: "sketchiX",
    category: "Diagrams & sketches",
    description: "Edit diagrams, freehand sketches and reusable vector shapes.",
    color: "#428e9d",
    imports: [
      ["file", "Diagram (draw.io, SVG, PlantUML, PPTX, VSDX, JSON)"],
      ["image", "Insert image"],
    ],
  },
  {
    id: "mindiX",
    name: "mindiX",
    category: "Mind mapping",
    description: "Explore branches, connect ideas and plan next steps.",
    color: "#9465b3",
    imports: [
      ["file", "Mind map JSON"],
    ],
  },
  {
    id: "projectiX",
    name: "projectiX",
    category: "Project planning",
    description: "Schedule tasks, dependencies and milestones on a Gantt.",
    color: "#5a9772",
    imports: [
      ["file", "Project XML / JSON"],
    ],
  }
];
