import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  acceptPolicies, assertFixtureAppPath, connect, freePort, isolatedEnvironment,
  pointerClick, sleep, verifyIdentity, waitFor,
} from "./desktop-smoke-fixture.mjs";
import { verifyExperimentalExecutable } from "./experimental-executable.mjs";
import { captureNativeSmokeScreenshot, resizeOwnedSmokeViewport } from "./native-smoke-viewport.mjs";
import { createOwnedWindowPresentation } from "./owned-window-presentation.mjs";
import { createOwnedWorkerDebugger } from "./owned-worker-debugger.mjs";
import { captureRendererBuild, verifyRendererBuild } from "./renderer-build-observation.mjs";
import { ROOT_ACCEPTANCE_EXIT_TIMEOUT_MS } from "./v1400-desktop-acceptance-lib.mjs";

const q = JSON.stringify;
const exec = promisify(execFile);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const redactDiagnosticPayload = (value, secret) =>
  String(value)
    .replaceAll(secret, "[redacted]")
    .replace(/data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, "[redacted-data-url]")
    .replace(/[a-z0-9+/]{512,}={0,2}/gi, "[redacted-base64]");
const require = createRequire(import.meta.url);
const buildArtifacts = require("./build-experimental-runtime.cjs");
const ROOT_LAUNCH_ENVIRONMENT_NAMES = [
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "ALLUSERSPROFILE",
  "TEMP", "TMP", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "WORKBUDDY_CONFIG_DIR", "ZCODE_HOME",
  "CODEX_PLUS_STATE_DIR", "DSH_HOME", "QODER_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "MSH_EXPERIMENTAL", "MSH_USER_DATA_DIR", "MSH_DISABLE_AUTO_DEPENDENCIES", "MSH_NOTIFICATION_FIXTURE",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY",
];

export async function createV1392DesktopFixture({ respond, requireBuildReceipt = true }) {
  assert.equal(process.platform, "win32");
  const acceptanceMode = process.env.MSH_1400_DESKTOP_ACCEPTANCE === "1";
  assert.equal(process.env.MSH_SMOKE_PACKAGED_EXE, undefined);
  assert.equal(process.argv.includes("--run-after-root-clearance"), true,
    "Root must release the exclusive desktop slot before this test is started");
  assert.equal(typeof requireBuildReceipt, "boolean");
  let marker = process.env.MSH_1392_BUILD_ID;
  let htmlSha256 = process.env.MSH_1392_HTML_SHA256;
  if (requireBuildReceipt && !acceptanceMode) {
    assert.match(marker ?? "", /^[a-f0-9-]{36}$/i, "An explicit parent build ID is required");
    assert.match(htmlSha256 ?? "", /^[a-f0-9]{64}$/, "An explicit parent HTML SHA-256 is required");
  } else if (acceptanceMode) {
    assert.equal(marker, undefined, "Root acceptance does not accept a pre-selected build ID");
    assert.equal(htmlSha256, undefined, "Root acceptance does not accept a pre-selected renderer hash");
  } else {
    assert.equal(marker, undefined, "Receipt-optional mode does not accept a build ID");
    assert.equal(htmlSha256, undefined, "Receipt-optional mode does not accept a parent HTML hash");
  }
  const version = JSON.parse(await readFile("package.json", "utf8")).version;
  assert.equal(version, "1.4.02");
  let buildReceiptPath;
  let buildReceiptBytes;
  let buildReceipt;
  let buildAttempt;
  if (requireBuildReceipt && !acceptanceMode) {
    buildReceiptPath = resolve(".impeccable/review/experimental-build-attempts", `${marker}.json`);
    buildReceiptBytes = await readFile(buildReceiptPath);
    const claimedReceipt = JSON.parse(buildReceiptBytes.toString("utf8"));
    assert.equal(claimedReceipt.id, marker);
    assert.equal(claimedReceipt.version, version);
    assert.equal(resolve(claimedReceipt.root).toLowerCase(), resolve(".").toLowerCase());
    buildAttempt = {
      id: marker,
      root: resolve("."),
      receiptPath: buildReceiptPath,
      startedAt: claimedReceipt.startedAt,
      version,
    };
    buildReceipt = buildArtifacts.verifyBuildAttempt(resolve("."), buildAttempt);
    assert.equal(buildReceipt.source, buildArtifacts.RECEIPT_SOURCE);
    assert.equal(buildReceipt.artifactRoot, buildArtifacts.ARTIFACT_ROOT);
    assert.deepEqual(buildReceipt.requiredArtifacts, buildArtifacts.requiredArtifacts);
    assert.equal(buildReceipt.artifactCount, buildReceipt.artifacts.length);
    assert.ok(buildReceipt.artifacts.length > buildReceipt.requiredArtifacts.length);
    const manifestIndex = buildReceipt.artifacts.find(artifact => artifact.file === "renderer/index.html");
    assert.equal(manifestIndex?.sha256, htmlSha256);
  }

  const resumePath = process.env.MSH_1392_DESKTOP_RESUME_RECEIPT;
  let resume;
  if (acceptanceMode)
    assert.equal(resumePath, undefined, "Root acceptance requires a fresh natural launch");
  if (resumePath) {
    assert.equal(requireBuildReceipt, true, "Only a receipt-bound fixture may resume");
    const receiptPath = await realpath(resumePath);
    assert.equal(dirname(receiptPath).toLowerCase().startsWith(resolve(".impeccable/review/v1392-desktop-").toLowerCase()), true);
    assert.equal(basename(receiptPath), "result.json");
    resume = JSON.parse(await readFile(receiptPath, "utf8"));
    assert.equal(resume.version, version); assert.equal(resume.marker, marker); assert.equal(resume.htmlSha256, htmlSha256);
    assert.equal(resume.outcome?.code, 0, "Only a naturally ended owned fixture may be resumed");
    const existing = await realpath(resume.temporary);
    assert.equal(dirname(existing).toLowerCase(), (await realpath(tmpdir())).toLowerCase());
    assert.ok(basename(existing).includes("v1392-desktop-"));
    assert.equal(resolve(resume.profile).toLowerCase(), join(existing, "profile").toLowerCase());
    assert.equal(resolve(resume.workspace).toLowerCase(), join(existing, "workspace").toLowerCase());
    resume.temporary = existing;
  }
  const temporary = resume?.temporary ?? await mkdtemp(join(tmpdir(), "mingshen-v1392-desktop-"));
  const evidence = process.env.MSH_1400_DESKTOP_EVIDENCE
    ? resolve(process.env.MSH_1400_DESKTOP_EVIDENCE)
    : resolve(".impeccable/review", `v1392-desktop-${Date.now()}-${randomUUID().slice(0, 8)}`);
  const profile = join(temporary, "profile");
  const workspace = join(temporary, "workspace");
  await Promise.all([
    mkdir(evidence, { recursive: acceptanceMode }),
    mkdir(workspace, { recursive: true }),
  ]);
  await exec("git", ["check-ignore", "--no-index", join(evidence, "result.json")], { windowsHide: true });
  const secret = randomUUID();
  const errors = [], fixtureErrors = [], checks = [], captures = [], requests = [], cleanup = [];
  let runtimeBeforeLaunch;
  let executable;
  if (!acceptanceMode) {
    runtimeBeforeLaunch = verifyExperimentalExecutable();
    checks.push({ name: "experimental-runtime-fingerprint", phase: "before-launch", ...runtimeBeforeLaunch });
    executable = runtimeBeforeLaunch.executable;
  }
  let runtimeAtLaunch, runtimeAtExit;
  const requireBase = q(resolve("apps/desktop/package.json"));
  const nonce = randomUUID();
  const identityExpression = `(()=>{const {app}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
    return{pid:process.pid,executable:process.execPath,argv:process.argv,cwd:process.cwd(),appPath:app.getAppPath(),userData:app.getPath('userData')}})()`;
  let child, childExit, main, renderer, worker, presentation, identity, build, pausedFrame;
  let rootLaunch;
  const acceptancePaths = acceptanceMode
    ? {
        request: process.env.MSH_1400_ROOT_LAUNCH_REQUEST,
        manifest: process.env.MSH_1400_ROOT_LAUNCH_MANIFEST,
        exit: process.env.MSH_1400_ROOT_LAUNCH_EXIT,
        buildSelection: process.env.MSH_1400_ROOT_BUILD_SELECTION,
      }
    : null;
  if (acceptanceMode) {
    for (const [name, value] of Object.entries(acceptancePaths))
      assert.ok(isAbsolute(value ?? ""), `Root acceptance ${name} path must be absolute`);
  }
  let owned = false, stage = "prepare", failure, completed = false, outcome;
  const activeResponses = new Set();

  const server = createServer(async (request, response) => {
    activeResponses.add(response);
    response.once("close", () => activeResponses.delete(response));
    try {
      const chunks = []; let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        assert.ok(size <= 4 * 1024 * 1024, "Synthetic request body exceeds bound");
        chunks.push(chunk);
      }
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/v1/responses");
      assert.equal(request.headers.authorization, `Bearer ${secret}`);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.ok(
        ["v1392-desktop-fixture", "v1400-subagent-override"].includes(body.model),
        `Unexpected synthetic model: ${body.model}`,
      );
      const receipt = { at: Date.now(), index: requests.length, model: body.model,
        functions: (body.input ?? []).filter((item) => item.type === "function_call").map((item) => item.name) };
      requests.push(receipt);
      const finish = (text, output = []) => {
        if (response.destroyed || response.writableEnded) return;
        if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        if (text) response.write(`data: ${q({ type: "response.output_text.delta", delta: text })}\n\n`);
        response.end(`data: ${q({ type: "response.completed", response: { status: "completed", output,
          usage: { input_tokens: 120, output_tokens: 40, total_tokens: 160 } } })}\n\n`);
      };
      if ((body.instructions ?? "").includes("会话标题生成")) finish("1.4.02 本地验收");
      else await respond({ body, response, finish, receipt });
    } catch (error) {
      fixtureErrors.push(redactDiagnosticPayload(error.stack ?? error, secret));
      if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain" });
      if (!response.writableEnded) response.end("Isolated 1.4.02 fixture rejected this request");
    }
  });

  async function verifyMain() {
    assert.ok(child && main, "An owned main process is required");
    const reply = pausedFrame
      ? await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, expression: identityExpression, returnByValue: true })
      : { result: { value: await main.evaluate(identityExpression) } };
    assert.ok(!reply.exceptionDetails);
    const value = reply.result.value;
    assert.equal(value.pid, child.pid);
    assert.equal(resolve(value.executable).toLowerCase(), resolve(executable).toLowerCase());
    assert.equal(resolve(value.cwd).toLowerCase(), resolve("apps/desktop").toLowerCase());
    assertFixtureAppPath(value.appPath, executable, resolve("apps/desktop"), pausedFrame ? "paused-loader" : "application");
    assert.ok(resolve(value.userData).toLowerCase().startsWith(`${resolve(temporary)}${sep}`.toLowerCase()));
    if (!pausedFrame) assert.equal(resolve(value.userData).toLowerCase(), profile.toLowerCase());
    assert.ok(value.argv.includes(`--user-data-dir=${profile}`));
    return value;
  }

  async function verifyListener(port) {
    assert.ok(child?.pid && child.exitCode === null && child.signalCode === null);
    let pids;
    let source = "Get-NetTCPConnection";
    let cimError;
    try {
      const result = await exec("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
        `$ErrorActionPreference='Stop';@(Get-NetTCPConnection -LocalPort ${port} -State Listen | Select-Object -ExpandProperty OwningProcess -Unique) | ConvertTo-Json -Compress`],
      { windowsHide: true, maxBuffer: 16 * 1024, timeout: 3_000 });
      const value = JSON.parse(result.stdout.trim());
      pids = Array.isArray(value) ? value : [value];
    } catch (error) {
      cimError = String(error.stderr ?? error.message).trim().slice(0, 2000);
      const result = await exec("netstat.exe", ["-ano", "-p", "tcp"], { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 3_000 });
      pids = [...new Set(result.stdout.split(/\r?\n/)
        .filter((line) => /\sLISTENING\s/.test(line) && new RegExp(`:${port}\\s`).test(line))
        .map((line) => Number(line.trim().split(/\s+/).at(-1)))
        .filter((value) => Number.isSafeInteger(value) && value > 0))];
      source = "netstat-fallback";
    }
    assert.deepEqual(pids, [child.pid],
      `The ${port} debugger listener must belong only to the exact spawned source process${cimError ? ` (CIM unavailable: ${cimError})` : ""}`);
    checks.push({ name: "debugger-listener-ownership", port, pid: child.pid, source, ...(cimError ? { cimError } : {}) });
  }

  function waitForAcceptanceReceipt(path, label, timeoutMs) {
    return (async () => {
      const deadline = Date.now() + timeoutMs;
      let lastError;
      while (Date.now() < deadline) {
        try {
          return JSON.parse(await readFile(path, "utf8"));
        } catch (error) {
          lastError = error;
          await sleep(120);
        }
      }
      throw new Error(`Timed out waiting for the ${label}: ${path}`, { cause: lastError });
    })();
  }

  async function adoptRootLaunch(manifest, request) {
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.source, "run-experimental-acceptance-manifest");
    assert.equal(manifest.success, true);
    assert.equal(manifest.version, version);
    assert.equal(resolve(manifest.root).toLowerCase(), resolve(".").toLowerCase());
    assert.equal(Number.isSafeInteger(manifest.pid) && manifest.pid > 0, true);
    assert.equal(resolve(manifest.profile).toLowerCase(), profile.toLowerCase());
    assert.equal(resolve(manifest.appPath).toLowerCase(), resolve("apps/desktop").toLowerCase());
    assert.equal(resolve(manifest.launchRequestPath).toLowerCase(), request.requestPath.toLowerCase());
    assert.equal(resolve(manifest.buildSelectionPath).toLowerCase(), acceptancePaths.buildSelection.toLowerCase());
    assert.equal(resolve(manifest.launchManifestPath).toLowerCase(), acceptancePaths.manifest.toLowerCase());
    assert.equal(resolve(manifest.launchExitPath).toLowerCase(), acceptancePaths.exit.toLowerCase());
    assert.equal(manifest.mainPort, request.mainPort);
    assert.equal(manifest.rendererPort, request.rendererPort);

    marker = manifest.build?.id;
    htmlSha256 = manifest.build?.rendererIndexSha256;
    assert.match(marker ?? "", /^[a-f0-9-]{36}$/i);
    assert.match(htmlSha256 ?? "", /^[a-f0-9]{64}$/);
    buildReceiptPath = resolve(manifest.build.receiptPath);
    buildReceiptBytes = await readFile(buildReceiptPath);
    const claimedReceipt = JSON.parse(buildReceiptBytes.toString("utf8"));
    assert.equal(claimedReceipt.id, marker);
    assert.equal(claimedReceipt.version, version);
    buildAttempt = {
      id: marker,
      root: resolve("."),
      receiptPath: buildReceiptPath,
      startedAt: claimedReceipt.startedAt,
      version,
    };
    buildReceipt = buildArtifacts.verifyBuildAttempt(resolve("."), buildAttempt);
    const indexArtifact = buildReceipt.artifacts.find(artifact => artifact.file === "renderer/index.html");
    assert.equal(manifest.build.manifestHash, buildReceipt.manifestHash);
    assert.equal(htmlSha256, indexArtifact?.sha256);
    assert.equal(manifest.build.artifactCount, buildReceipt.artifactCount);
    assert.equal(manifest.build.totalBytes, buildReceipt.totalBytes);

    child = { pid: manifest.pid, exitCode: null, signalCode: null };
    executable = resolve(manifest.executable);
    runtimeBeforeLaunch = verifyExperimentalExecutable();
    assert.equal(resolve(runtimeBeforeLaunch.target).toLowerCase(), executable.toLowerCase());
    assert.deepEqual(
      {
        target: runtimeBeforeLaunch.target,
        fingerprint: runtimeBeforeLaunch.fingerprint,
        executableHash: runtimeBeforeLaunch.executableHash,
      },
      {
        target: manifest.runtime.target,
        fingerprint: manifest.runtime.fingerprint,
        executableHash: manifest.runtime.executableHash,
      },
    );
    checks.push({
      name: "root-launch-adoption",
      phase: "after-root-launch",
      pid: child.pid,
      executable,
      profile,
      buildId: marker,
      buildManifestHash: buildReceipt.manifestHash,
      rendererIndexSha256: htmlSha256,
    });
    rootLaunch = {
      entry: "run-experimental.cmd",
      mode: "acceptance",
      adopted: true,
      pid: child.pid,
      executable,
      profile,
      launchManifestPath: acceptancePaths.manifest,
      launchExitPath: acceptancePaths.exit,
      buildPointerPath: acceptancePaths.buildSelection,
      buildId: marker,
      rendererIndexSha256: htmlSha256,
      runtimeFingerprint: runtimeBeforeLaunch.fingerprint,
    };
    childExit = waitForAcceptanceReceipt(
      acceptancePaths.exit,
      "root acceptance launch exit receipt",
      ROOT_ACCEPTANCE_EXIT_TIMEOUT_MS,
    ).then((exit) => {
      assert.equal(exit.schemaVersion, 1);
      assert.equal(exit.source, "run-experimental-acceptance-exit");
      assert.equal(exit.pid, child.pid);
      return { ...exit.outcome, receipt: exit };
    });
    return manifest;
  }

  async function verify() {
    assert.equal(owned, true);
    await verifyMain();
    assert.equal(await renderer.evaluate("globalThis.__v1392DesktopNonce"), nonce);
  }

  async function bind() {
    await verifyMain();
    const url = await renderer.evaluate("location.href");
    assert.ok(new URL(url).pathname.endsWith("/renderer/index.html"));
    assert.equal(new URL(url).protocol, "file:");
    await main.evaluate(`(async()=>{if(process.pid!==${child.pid})throw new Error('Bind PID changed');
      const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
      const windows=BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&w.webContents.getURL()===${q(url)});
      if(windows.length!==1)throw new Error('Bind requires the unique exact owned renderer');
      return windows[0].webContents.executeJavaScript(${q(`globalThis.__v1392DesktopNonce=${q(nonce)};true`)});})()`);
    owned = true;
    await verify();
  }

  async function reload(expectedStyle) {
    await verify();
    owned = false;
    await renderer.send("Page.reload");
    await waitFor(renderer, `globalThis.__v1392DesktopNonce!==${q(nonce)} &&
      Boolean(window.mingshen?.getAppInfo)&&!document.querySelector('.app-loading,.boot-shell')&&
      document.documentElement?.dataset.interfaceStyle===${q(expectedStyle)}`);
    await bind();
  }

  async function capture(label) {
    await verify();
    const image = await captureNativeSmokeScreenshot(renderer);
    const bytes = Buffer.from(image.data, "base64");
    const path = join(evidence, `${label}.png`);
    await writeFile(path, bytes);
    const receipt = { label, path, viewport: image.viewport, bytes: bytes.length, sha256: hash(bytes) };
    captures.push(receipt);
    return receipt;
  }

  async function resize(label, width, height) {
    await verify();
    const receipt = await resizeOwnedSmokeViewport({ main, renderer, pid: child.pid,
      nonceExpression: "globalThis.__v1392DesktopNonce", width, height });
    checks.push({ name: "native-viewport", label, ...receipt });
    return receipt;
  }

  async function key(keyName, code, virtualKey, modifiers = 0) {
    await verify();
    await renderer.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code,
      windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey, modifiers,
      ...(keyName === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) });
    await renderer.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code,
      windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey, modifiers });
  }

  async function fill(expression, text) {
    await verify();
    await pointerClick(renderer, expression);
    await key("a", "KeyA", 65, 2);
    await renderer.send("Input.insertText", { text });
  }

  async function open() {
    let launchStartedAt = Date.now();
    await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
    const localOrigin = `http://127.0.0.1:${server.address().port}`;
    const env = await isolatedEnvironment(temporary);
    for (const name of Object.keys(env)) if (["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY"].includes(name.toUpperCase())) delete env[name];
    Object.assign(env, { HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1",
      NO_PROXY: "127.0.0.1,localhost", NODE_USE_ENV_PROXY: "1" });
    const [mainPort, firstRendererPort] = await Promise.all([freePort(), freePort()]);
    const rendererPort = firstRendererPort === mainPort ? await freePort() : firstRendererPort;
    if (acceptanceMode) {
      const request = {
        schemaVersion: 1,
        source: "run-experimental-acceptance-request",
        version,
        root: resolve("."),
        appPath: resolve("apps/desktop"),
        profile,
        evidence,
        localOrigin,
        mainPort,
        rendererPort,
        requestedAt: new Date().toISOString(),
        requestPath: acceptancePaths.request,
        buildSelectionPath: acceptancePaths.buildSelection,
        launchManifestPath: acceptancePaths.manifest,
        launchExitPath: acceptancePaths.exit,
        environment: Object.fromEntries(
          ROOT_LAUNCH_ENVIRONMENT_NAMES
            .filter((name) => typeof env[name] === "string")
            .map((name) => [name, env[name]]),
        ),
      };
      await writeFile(acceptancePaths.request, `${q(request, null, 2)}\n`, { flag: "wx" });
      const manifest = await waitForAcceptanceReceipt(
        acceptancePaths.manifest,
        "root acceptance launch manifest",
        20 * 60_000,
      );
      await adoptRootLaunch(manifest, request);
      launchStartedAt = Date.parse(manifest.startedAt);
      assert.ok(Number.isFinite(launchStartedAt));
    } else {
      child = spawn(executable, [`--inspect-brk=${mainPort}`, ".", `--remote-debugging-port=${rendererPort}`,
        `--mingshen-user-data=${profile}`, `--user-data-dir=${profile}`,
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--proxy-server=http://127.0.0.1:1",
        "--proxy-bypass-list=127.0.0.1", "--disable-background-networking"],
      { cwd: resolve("apps/desktop"), env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
      const stderr = [];
      child.stderr.on("data", (chunk) => { stderr.push(String(chunk)); if (stderr.length > 200) stderr.shift(); });
      childExit = new Promise((done) => {
        child.once("error", (error) => done({ error: String(error) }));
        child.once("exit", (code, signal) => done({ code, signal }));
      });
    }
    const mainListenerDeadline = Date.now() + 30_000;
    let mainListenerError;
    while (Date.now() < mainListenerDeadline) {
      try { await verifyListener(mainPort); mainListenerError = undefined; break; }
      catch (error) { mainListenerError = error; await sleep(120); }
    }
    if (mainListenerError) throw mainListenerError;
    main = await connect(mainPort, "main", errors);
    const paused = new Promise((done) => { const remove = main.onEvent("Debugger.paused", (value) => { remove(); done(value); }); });
    await main.send("Debugger.enable");
    await main.send("Runtime.runIfWaitingForDebugger");
    pausedFrame = (await paused).callFrames[0].callFrameId;
    await verifyMain();
    const guard = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true,
      expression: `(()=>{if(process.pid!==${child.pid})throw new Error('Network guard PID changed');
      const builtin=process.getBuiltinModule.bind(process),electron=builtin('module').createRequire(${requireBase})('electron');
      const allowed=value=>{try{return new URL(value instanceof Request?value.url:String(value)).origin===${q(localOrigin)}}catch{return false}};
      const nativeFetch=globalThis.fetch;globalThis.fetch=(input,options)=>allowed(input)?nativeFetch(input,options):String(input).includes('/rest/v1/rpc/')?Promise.resolve(Response.json([])):Promise.reject(new Error('Isolated 1392 fixture blocks external network'));
      const nativeConnect=builtin('net').Socket.prototype.connect;builtin('net').Socket.prototype.connect=function(...input){
        const args=Array.isArray(input[0])?input[0]:input,raw=args[0],o=typeof raw==='object'&&raw!==null?raw:{port:raw,host:args[1]};
        if(String(o.host||o.hostname)!=='127.0.0.1'||Number(o.port)!==${server.address().port})throw new Error('Blocked external socket');return nativeConnect.apply(this,input)};
      const deny=()=>{throw new Error('Blocked external network')};builtin('tls').connect=deny;
      for(const name of ['dns','dns/promises'])for(const nameKey of Object.keys(builtin(name)))if(/^(lookup|resolve|reverse)/.test(nameKey)&&typeof builtin(name)[nameKey]==='function')builtin(name)[nameKey]=deny;
      builtin('module').syncBuiltinESMExports();electron.app.on('session-created',session=>session.webRequest.onBeforeRequest(
        {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)})));
      return true})()` });
    assert.ok(!guard.exceptionDetails && guard.result.value);
    worker = createOwnedWorkerDebugger({
      client: main,
      verify: verifyMain,
      onFailure: (error) => errors.push(redactDiagnosticPayload(error, secret)),
    });
    await worker.enable();
    await main.send("Debugger.resume"); pausedFrame = null;
    await main.send("Debugger.disable");
    const rendererListenerDeadline = Date.now() + 20_000;
    let rendererListenerError;
    while (Date.now() < rendererListenerDeadline) {
      try { await verifyListener(rendererPort); rendererListenerError = undefined; break; }
      catch (error) { rendererListenerError = error; await sleep(120); }
    }
    if (rendererListenerError) throw rendererListenerError;
    renderer = await connect(rendererPort, "renderer", errors);
    await renderer.send("Page.enable"); await renderer.send("Runtime.enable"); await renderer.send("Inspector.enable");
    identity = await verifyIdentity(main, renderer, child, executable, temporary, version);
    await bind();
    const rendererReadyAt = Date.now();
    const startup = {
      startedAt: new Date(launchStartedAt).toISOString(),
      rendererReadyAt: new Date(rendererReadyAt).toISOString(),
      durationMs: rendererReadyAt - launchStartedAt,
      boundary:
        "Measured from exact owned-process spawn through renderer binding and initial application readiness; excludes profile creation, build verification and scenario setup.",
    };
    runtimeAtLaunch = verifyExperimentalExecutable();
    assert.equal(resolve(runtimeAtLaunch.target).toLowerCase(), resolve(executable).toLowerCase());
    assert.equal(runtimeAtLaunch.fingerprint, runtimeBeforeLaunch.fingerprint);
    assert.equal(runtimeAtLaunch.executableHash, runtimeBeforeLaunch.executableHash);
    checks.push({ name: "experimental-runtime-fingerprint", phase: "after-launch", ...runtimeAtLaunch });
    presentation = createOwnedWindowPresentation({ enabled: false, getMain: () => main, getRenderer: () => renderer,
      getPid: () => child.pid, verify, requireBase, nonceExpression: () => `globalThis.__v1392DesktopNonce===${q(nonce)}` });
    await presentation.apply();
    const desktopState = await renderer.evaluate("window.mingshen.getDesktopState()");
    if (!desktopState.accepted) await acceptPolicies(renderer);
    if (await renderer.evaluate('Boolean(document.querySelector("[data-testid=enter-local-workbench]"))'))
      await pointerClick(renderer, 'document.querySelector("[data-testid=enter-local-workbench]")');
    build = await captureRendererBuild(renderer, { isVerified: () => owned, verify });
    if (requireBuildReceipt) assert.equal(build.index.sha256, htmlSha256);
    checks.push({ name: "owned-identity", identity });
    return { localOrigin, secret, startup };
  }

  async function close(error) {
    if (error) failure = redactDiagnosticPayload(error.stack ?? error, secret);
    else completed = true;
    if (error && renderer && owned) {
      try { await capture("failure"); } catch (captureError) { cleanup.push(`Failure capture: ${captureError}`); }
      try { await writeFile(join(evidence, "failure-diagnostic.json"), redactDiagnosticPayload(
        q(await renderer.evaluate(`({style:document.documentElement.dataset.interfaceStyle,
          theme:document.documentElement.dataset.theme,body:document.body.innerText.slice(0,16000),dialogs:[...document.querySelectorAll('[role=dialog],.dialog')].map(e=>e.className)})`), null, 2),
        secret,
      )); }
      catch (diagnosticError) { cleanup.push(`Failure diagnostic: ${diagnosticError}`); }
    }
    if (build && renderer && owned) {
      try {
        await verifyRendererBuild(renderer, build, { isVerified: () => owned, verify });
        if (requireBuildReceipt) {
          assert.deepEqual(await readFile(buildReceiptPath), buildReceiptBytes);
          assert.deepEqual(buildArtifacts.verifyBuildAttempt(resolve("."), buildAttempt), buildReceipt);
          assert.equal(buildReceipt.artifacts.find(artifact => artifact.file === "renderer/index.html")?.sha256, htmlSha256);
        }
        await worker?.assertHealthy();
      } catch (error) { cleanup.push(`Frozen build verification: ${error}`); }
    }
    for (const response of activeResponses) if (!response.writableEnded) response.end();
    if (presentation && owned) try { await presentation.restore(); } catch (error) { cleanup.push(`Presentation restore: ${error}`); }
    if (renderer && owned) {
      try { await verify(); await renderer.evaluate("setTimeout(()=>{void window.mingshen.desktopAction('quit')},50);true"); }
      catch (error) { cleanup.push(`Public quit: ${error}`); }
    }
    if (pausedFrame) {
      try {
        await verifyMain();
        const reply = await main.send("Debugger.evaluateOnCallFrame", { callFrameId: pausedFrame, returnByValue: true,
          expression: "setTimeout(()=>process.exit(125),50);true" });
        assert.ok(!reply.exceptionDetails && reply.result.value);
        await main.send("Debugger.resume"); pausedFrame = null;
        cleanup.push("Startup failed before application load; only the identity-verified paused source loader was exited");
      } catch (error) { cleanup.push(`Paused loader exit: ${error}`); }
    }
    worker?.connectionClosed();
    main?.close(); renderer?.close();
    if (childExit) {
      outcome = await Promise.race([childExit, sleep(20_000).then(() => null)]);
      if (!outcome && acceptanceMode && child?.pid) {
        try {
          await exec("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
          cleanup.push("Root-launched application did not exit naturally and its failed acceptance process tree was terminated");
          outcome = await Promise.race([childExit, sleep(10_000).then(() => null)]);
        } catch (terminationError) {
          cleanup.push(`Failed root-launched application termination: ${terminationError}`);
        }
      } else if (!outcome) cleanup.push("Owned application did not exit naturally; profile retained; no process forced");
      else if (outcome.code !== 0) cleanup.push(`Owned application exit: ${q(outcome)}`);
      if (acceptanceMode && outcome && outcome.natural !== true)
        cleanup.push("Root acceptance did not record a natural zero exit");
    }
    if (runtimeBeforeLaunch) {
      try {
        runtimeAtExit = verifyExperimentalExecutable();
        assert.equal(runtimeAtExit.fingerprint, runtimeBeforeLaunch.fingerprint);
        assert.equal(runtimeAtExit.executableHash, runtimeBeforeLaunch.executableHash);
        checks.push({ name: "experimental-runtime-fingerprint", phase: "after-exit", ...runtimeAtExit });
      } catch (error) { cleanup.push(`Experimental runtime fingerprint after exit: ${error}`); }
    }
    if (requireBuildReceipt) {
      try {
        const manifestAtExit = buildArtifacts.verifyBuildAttempt(resolve("."), buildAttempt);
        assert.deepEqual(manifestAtExit, buildReceipt);
        checks.push({ name: "complete-build-manifest", phase: "after-exit",
          artifactCount: manifestAtExit.artifactCount, totalBytes: manifestAtExit.totalBytes, manifestHash: manifestAtExit.manifestHash });
      } catch (error) { cleanup.push(`Complete build manifest after exit: ${error}`); }
    }
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    const result = { success: completed && outcome?.code === 0 && (!acceptanceMode || outcome?.natural === true) &&
        !cleanup.length && !errors.length && !fixtureErrors.length,
      version, marker: marker ?? null, htmlSha256: htmlSha256 ?? null, requireBuildReceipt,
      evidence, temporary, profile, workspace, stage, failure, identity,
      buildReceipt: buildReceipt ? {
        ...buildReceipt,
        path: buildReceiptPath,
      } : null,
      rootLaunch,
      runtimeFingerprint: { beforeLaunch: runtimeBeforeLaunch, atLaunch: runtimeAtLaunch, atExit: runtimeAtExit },
      build, checks, captures, requests, errors, fixtureErrors, cleanup, outcome, presentation: presentation?.receipt,
      boundary: "Source-only Electron on a separate non-input desktop, with an isolated home/profile and loopback synthetic provider. CDP input targets only the owned renderer. Native window size and DPR remain authoritative. No installed app, installer, user database, paid API, physical mouse, visibility override, CSS override or animation-clock override is used. Retained fixture data is synthetic and ignored. This is not a clean-install, full Windows DPI matrix or real-provider certification." };
    await writeFile(join(evidence, "result.json"), `${q(result, null, 2)}\n`);
    console.log(q({ success: result.success, evidence, checks: checks.length, captures: captures.length,
      modelRequests: requests.length, stage, failure, errors, fixtureErrors, cleanup, outcome }, null, 2));
    if (!result.success) process.exitCode = 1;
    return result;
  }

  return { open, close, verify, bind, reload, capture, resize, key, fill,
    click: async (expression) => { await verify(); await pointerClick(renderer, expression); },
    get renderer() { return renderer; }, get main() { return main; }, get build() { return build; },
    get pid() { return child?.pid; },
    checks, errors, requests, evidence, temporary, profile, workspace,
    setStage(value) { stage = value; console.log(`Stage: ${value}`); },
  };
}
