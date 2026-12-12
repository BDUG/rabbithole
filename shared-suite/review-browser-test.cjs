const assert = require("node:assert/strict"),
  { chromium } = require("playwright"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { spawn } = require("node:child_process");
(async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "suite-review-")),
    server = spawn(
      "python3",
      [
        "server/server.py",
        "--port",
        "0",
        "--config",
        path.join(folder, "providers.json"),
        "--search-config",
        path.join(folder, "search.json"),
        "--skills-offline",
        "--disable-agent",
      ],
      { cwd: path.resolve(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"] },
    );
  let stderr = "";
  server.stderr.on("data", (d) => (stderr += d));
  const base = await new Promise((resolve, reject) => {
    let out = "";
    server.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/listening on (\S+)/);
      if (m) resolve("http://" + m[1]);
    });
    server.on("exit", () => reject(Error(stderr)));
    setTimeout(() => reject(Error(stderr)), 10000).unref();
  });
  const browser = await chromium.launch({
    executablePath: (process.env.CHROMIUM_PATH || '/usr/bin/google-chrome'),
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1500, height: 1000 },
    });
    let aiCalls = 0;
    await page.route("**/api/chat", (r) => {
      aiCalls++;
      return r.fulfill({ json: { text: "No requests expected" } });
    });
    await page.goto(base + "/");
    const apps = await page.evaluate(() => SuiteApps.map((a) => a.id));
    for (const app of apps) {
      console.log("Review " + app);
      await page.goto(base + "/" + app + "/");
      await page.waitForFunction(
        () =>
          window.SuiteWorkspaceAdapter?.snapshot ||
          window.SuiteAgentAdapter?.snapshot ||
          window.ShelliXDiagnostics,
      );
      const before = await page.evaluate(() =>
        window.SuiteWorkspaceAdapter?.snapshot
          ? JSON.stringify(SuiteWorkspaceAdapter.snapshot())
          : window.SuiteAgentAdapter?.snapshot
            ? JSON.stringify(SuiteAgentAdapter.snapshot())
            : "audit",
      );
      await page.locator("#suite-review-open").click();
      await page.waitForFunction(() =>
        document
          .querySelector("#rv-status")
          ?.textContent.includes("Review refreshed"),
      );
      assert.match(
        await page.locator("#rv-context").textContent(),
        new RegExp(app),
      );
      assert.equal(
        await page.evaluate(() =>
          window.SuiteWorkspaceAdapter?.snapshot
            ? JSON.stringify(SuiteWorkspaceAdapter.snapshot())
            : window.SuiteAgentAdapter?.snapshot
              ? JSON.stringify(SuiteAgentAdapter.snapshot())
              : "audit",
        ),
        before,
      );
      assert.equal(aiCalls, 0);
      await page.locator("#rv-close").click();
    }

  } finally {
    await browser.close();
    server.kill("SIGTERM");
    await new Promise((resolve) => {
      if (server.exitCode !== null) return resolve();
      server.once("exit", resolve);
    });
    await fs.rm(folder, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
