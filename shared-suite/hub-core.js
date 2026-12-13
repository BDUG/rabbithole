/* Shared navigation and inventory queries; never mutates an app document. */
(function (root) {
  "use strict";
  const searchText = (value) =>
    String(value ?? "").normalize("NFKC").toLowerCase();
  function preferences(value = {}) {
    const ids = (v) =>
      Array.isArray(v)
        ? [
            ...new Set(
              v.filter(
                (s) =>
                  typeof s === "string" && /^[a-zA-Z][a-zA-Z0-9]*$/.test(s),
              ),
            ),
          ].slice(0, 64)
        : [];
    return {
      version: 1,
      density: value?.density === "compact" ? "compact" : "comfortable",
      reduceMotion: value?.reduceMotion === true,
      favorites: ids(value?.favorites),
      recent: ids(value?.recent),
    };
  }
  function appSearch(apps, query = "", prefs = {}) {
    const terms = searchText(query)
        .trim()
        .split(/\s+/)
        .filter(Boolean),
      p = preferences(prefs);
    return apps
      .filter((app) => {
        if (!terms.length) return true;
        const text = searchText([app.name, app.category, app.description].join(" "));
        return terms.every((term) => text.includes(term));
      })
      .map((app) => ({
        ...app,
        favorite: p.favorites.includes(app.id),
        recent: p.recent.indexOf(app.id),
      }))
      .sort(
        (a, b) =>
          Number(b.favorite) - Number(a.favorite) ||
          (a.recent < 0 ? 100 : a.recent) - (b.recent < 0 ? 100 : b.recent) ||
          a.name.localeCompare(b.name),
      );
  }
  const quickActions = [
    {
      id: "tasks",
      target: "suite-tasks-open",
      label: "Tasks across apps",
      description: "Search, edit and export saved notebook checklists.",
      keywords: "tasks notes todo planning",
    },
    {
      id: "review",
      target: "suite-review-open",
      label: "Review current work",
      description: "Inspect advisory findings without changing the document.",
      keywords: "review quality preflight audit issues",
    },
    {
      id: "catalogue",
      target: "suite-catalogue-open",
      label: "Templates & layouts",
      description: "Browse native starting points, layouts and saved copies.",
      keywords: "catalogue catalog template layout starter presets",
    },
    {
      id: "workspace",
      target: "suite-workspace-open",
      label: "Workspace commands",
      description: "Find editing actions, recovery points and project tools.",
      keywords: "workspace command find replace backup restore undo",
    },
    {
      id: "disk",
      target: "suite-disk-open",
      label: "Virtual disk",
      description: "Browse saved files and import or export.",
      keywords: "disk files storage import export",
    },
  ];
  function actionTargets() {
    return quickActions.map((action) => action.target);
  }
  function actionSearch(availableIds, query = "") {
    const available = new Set(availableIds),
      terms = searchText(query)
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    return quickActions
      .filter((action) => {
        const translate = root.TLALI18N?.t;
        const text = searchText(
          [
            action.label,
            action.description,
            action.keywords,
            typeof translate === "function" ? translate(action.label) : "",
            typeof translate === "function" ? translate(action.description) : "",
          ].join(" "),
        );
        return (
          available.has(action.target) &&
          terms.every((term) => text.includes(term))
        );
      })
      .map((action) => ({ ...action }));
  }
  function inventory(
    rows,
    {
      query = "",
      sort = "original",
      offset = 0,
      limit = 25,
      field = "",
      operator = "contains",
      value = "",
      sortKey = "",
      direction = "asc",
    } = {},
  ) {
    if (
      !Array.isArray(rows) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 1000
    ) {
      throw Error("Use inventory rows and a valid page range.");
    }
    if (
      !["contains", "equals", "empty", "atLeast", "atMost"].includes(
        operator,
      ) ||
      !["asc", "desc"].includes(direction) ||
      typeof field !== "string" ||
      typeof sortKey !== "string"
    ) {
      throw Error("Choose a valid inventory field filter and sort direction.");
    }
    const numeric = value => {
      if (
        (typeof value !== "number" && typeof value !== "string") ||
        String(value).trim() === ""
      ) {
        return null;
      }
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };
    const needsNumericBound =
      field && ["atLeast", "atMost"].includes(operator);
    const bound = needsNumericBound ? numeric(value) : null;
    if (needsNumericBound && bound === null) {
      throw Error("Enter a finite number for the inventory filter.");
    }
    const get = (row, key) => Object.hasOwn(row, key) ? row[key] : undefined;
    const blank = value =>
      value === undefined || value === null || String(value).trim() === "";
    const fieldMatch = row => {
      if (!field) return true;
      const cell = get(row, field);
      const text = searchText(cell);
      if (operator === "empty") {
        return blank(cell);
      }
      if (operator === "equals") {
        return !blank(cell) && text === searchText(value);
      }
      if (operator === "contains") return text.includes(searchText(value));
      const number = numeric(cell);
      return (
        number !== null &&
        (operator === "atLeast" ? number >= bound : number <= bound)
      );
    };
    const terms = searchText(query)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const label = (row) =>
      String(
        row.name ??
          row.title ??
          row.topic ??
          row.label ??
          row.path ??
          row.id ??
          row.type ??
          "",
      );
    let entries = rows
      .map((row, index) => ({ index, row }))
      .filter(({ row }) => {
        if (!fieldMatch(row)) return false;
        if (!terms.length) return true;
        const text = searchText(JSON.stringify(row));
        return terms.every((term) => text.includes(term));
      });
    if (sortKey) {
      const compare = new Intl.Collator(undefined, {
        numeric: true,
        sensitivity: "base",
      }).compare;
      entries.sort((a, b) => {
        const left = get(a.row, sortKey);
        const right = get(b.row, sortKey);
        // Missing values stay last in both directions; original identities remain stable.
        if (blank(left) || blank(right)) {
          return (
            Number(blank(left)) - Number(blank(right)) || a.index - b.index
          );
        }
        const leftNumber = numeric(left);
        const rightNumber = numeric(right);
        const order =
          leftNumber !== null && rightNumber !== null
            ? leftNumber - rightNumber
            : leftNumber !== null
              ? -1
              : rightNumber !== null
                ? 1
                : compare(String(left), String(right));
        return (
          order * (direction === "desc" ? -1 : 1) || a.index - b.index
        );
      });
    } else if (sort === "label") {
      const compare = new Intl.Collator(undefined, { numeric: true }).compare;
      entries.sort(
        (a, b) => compare(label(a.row), label(b.row)) || a.index - b.index,
      );
    } else if (sort === "type") {
      entries.sort(
        (a, b) =>
          String(a.row.kind ?? a.row.type ?? "").localeCompare(
            String(b.row.kind ?? b.row.type ?? ""),
          ) || a.index - b.index,
      );
    } else if (sort !== "original") {
      throw Error("Choose original, label or type ordering.");
    }
    const start = Math.min(
        offset,
        Math.max(0, Math.ceil(entries.length / limit) - 1) * limit,
      ),
      page = entries.slice(start, start + limit);
    return {
      total: rows.length,
      matched: entries.length,
      offset: start,
      limit,
      entries: page,
      all: entries,
    };
  }
  const api = {
    preferences,
    appSearch,
    inventory,
    actionTargets,
    actionSearch,
  };
  root.SuiteHubCore = api;
  if (typeof module === "object") module.exports = api;
})(globalThis);
