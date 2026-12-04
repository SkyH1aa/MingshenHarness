import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitAnimationFrames } from "./desktop-smoke-fixture.mjs";

const q = JSON.stringify;

export async function runWorkbenchFileTreeEffects({
  renderer, main, verifyMain, requireBase, pid, temporary, capture, pointerClick, waitFor, sleep, key, setStage, receipt, resizeViewport, folderOnly = false,
}) {
  const root = join(temporary, "synthetic-workspace");
  const nested = join(root, "aa-branch");
  await mkdir(nested, { recursive: true });
  await mkdir(join(root, "ab-empty"));
  const childText = "export const branchMarker = 'synthetic-tree-child';\n";
  await writeFile(join(nested, "child.ts"), childText);
  for (let start = 0; start < 140; start += 20) {
    await Promise.all(Array.from({ length: Math.min(20, 140 - start) }, (_, index) => {
      const number = String(start + index).padStart(3, "0");
      return writeFile(join(root, `root-${number}.ts`), `export const root${number} = 'synthetic-tree-${number}';\n`);
    }));
  }
  Object.assign(receipt, { root, rootFiles: 140, childFiles: 1, directories: 2, checks: [], boundaries: [
    "The workspace is an owned synthetic directory chosen through the ordinary visible product entry. An exact isolated-main directory-dialog response supplies that path; the real project-trust confirmation remains interactive and is declined. No renderer session, tree data, DOM or keyboard state is patched.",
    folderOnly ? "Focused first-folder keyboard traversal only. Root paging and command-palette search remain in the optional legacy matrix, not this result." : "This matrix checks 128-entry root paging and visible-row virtualization with a 142-entry root and one nested file, not an arbitrary million-file repository benchmark. Populated Git Diff and comment flows remain in their dedicated review smoke.",
    "Command palette Text Highlight is observed after real keyboard opening and search; it does not certify every search UI or all Unicode matching cases.",
  ] });
  const element = selector => `document.querySelector(${q(selector)})`;
  const click = selector => pointerClick(renderer, element(selector));
  const tree = '.file-tree[role="tree"][aria-label="工作区文件"]';
  const row = title => `${tree} .tree-row[title=${q(title)}]`;
  let dialogFixtureInstalled = false;
  try {
    setStage("Inspira file tree: real directory and untrusted-project entry");
    await resizeViewport(1440, 900);
    await click('.surface-navigation button[data-surface-action="conversation"]');
    await waitFor(renderer, 'Boolean(document.querySelector(".chat-view"))');
    const opened = await renderer.evaluate('Boolean(document.querySelector(".inspector-host:not([hidden]) .workspace-panel"))');
    if (!opened) await pointerClick(renderer, 'document.querySelector(".orbit-tool-rail button[data-orbit-action=review],.app-topbar button[aria-label=打开工作区]")');
    await click('.workspace-tabs button[data-workspace-tab="files"]');
    await waitFor(renderer, 'document.querySelector(".workspace-panel")?.dataset.workspaceTab==="files"&&Boolean(document.querySelector(".workspace-empty button"))');
    await verifyMain();
    await main.evaluate(`(()=>{if(process.pid!==${pid})throw new Error('Directory chooser ownership changed');
      if(globalThis.__materialWorkspaceDialog)throw new Error('Directory chooser fixture already installed');
      const dialog=process.getBuiltinModule('module').createRequire(${requireBase})('electron').dialog,original=dialog.showOpenDialog,calls=[];
      const fixture={calls,restored:false,restore(){if(fixture.restored)return;dialog.showOpenDialog=original;fixture.restored=true}};
      dialog.showOpenDialog=async function(...args){const options=args.at(-1);
        if(options?.title!=='选择工作目录'||JSON.stringify(options.properties)!==JSON.stringify(['openDirectory','createDirectory']))
          throw new Error('Unexpected native chooser refused by synthetic workspace fixture');
        calls.push({title:options.title,properties:options.properties,path:${q(root)}});
        return{canceled:false,filePaths:[${q(root)}]};};
      globalThis.__materialWorkspaceDialog=fixture;return true})()`);
    dialogFixtureInstalled = true;
    const draftBefore = await renderer.evaluate('document.querySelector(".composer textarea")?.value??null');
    await click(".workspace-empty button");
    await waitFor(renderer, 'document.querySelector(".mingshen-dialog[role=alertdialog] #mingshen-dialog-title")?.textContent.trim()==="是否信任此工作目录"');
    await waitFor(renderer, 'document.activeElement?.closest(".mingshen-dialog[role=alertdialog]")&&document.activeElement.textContent.trim()==="暂不信任"');
    await key("Escape", "Escape", 27);
    await waitFor(renderer, `!document.querySelector('.mingshen-dialog[role=alertdialog]')&&(async()=>{const id=document.querySelector('.session-row--selected,.chat-session-row--selected')?.closest('[data-session-id]')?.dataset.sessionId;return(await window.mingshen.getSession(id))?.workspacePath===${q(root)}})()`);
    await waitAnimationFrames(renderer, "selected workspace layout commit");
    const inspectorReopened = await renderer.evaluate('!document.querySelector(".inspector-host:not([hidden]) .workspace-panel")?.getClientRects().length');
    if (inspectorReopened)
      await pointerClick(renderer, 'document.querySelector(".orbit-tool-rail button[data-orbit-action=review],.app-topbar button[aria-label=打开工作区]")');
    await waitFor(renderer, 'Boolean(document.querySelector(".inspector-host:not([hidden]) .workspace-panel")?.getClientRects().length)');
    if (await renderer.evaluate('document.querySelector(".workspace-panel")?.dataset.workspaceTab!=="files"'))
      await click('.workspace-tabs button[data-workspace-tab="files"]');
    await waitFor(renderer, `Boolean(${element(`${tree} .tree-row`)}?.getClientRects().length)&&!${element(tree)}.hasAttribute('aria-busy')`);
    const chosen = await renderer.evaluate(`(async()=>{const id=document.querySelector('.session-row--selected,.chat-session-row--selected')?.closest('[data-session-id]')?.dataset.sessionId;
      return{session:await window.mingshen.getSession(id),trusted:await window.mingshen.getProjectTrust(${q(root)}),
        mounted:document.querySelectorAll(${q(`${tree} .tree-row`)}).length,page:!!document.querySelector(${q(`${tree} .tree-row[data-tree-page="."]`)}),
        height:document.querySelector(${q(tree)}).scrollHeight,viewport:document.querySelector(${q(tree)}).clientHeight}})()`);
    assert.equal(chosen.session.workspacePath, root);
    assert.equal(chosen.trusted, false);
    assert.equal(await renderer.evaluate('document.querySelector(".composer textarea")?.value??null'), draftBefore, "Directory choice and trust cancellation must not activate a starter or alter the draft");
    assert.ok(chosen.mounted > 0 && chosen.mounted < 128, "A 128-entry page must be virtualized instead of mounting the complete file list");
    assert.ok(chosen.height > chosen.viewport, "The large directory must retain real scrollable content");
    receipt.checks.push({ name: "ordinary-untrusted-directory-entry", chosen, trustDecision: "native Escape on the focused cancel control", inspectorReopened, draftPreserved: true });
    await capture("inspira-file-tree-natural-project-entry");

    setStage("Inspira file tree: native expand, parent, child and editor traversal");
    await click(row("aa-branch"));
    await waitFor(renderer, `${element(row("aa-branch"))}?.getAttribute('aria-expanded')==='true'&&Boolean(${element(row("aa-branch/child.ts"))}||${element(row("aa-branch\\child.ts"))})`);
    await key("ArrowLeft", "ArrowLeft", 37);
    await waitFor(renderer, `${element(row("aa-branch"))}?.getAttribute('aria-expanded')==='false'`);
    await key("ArrowRight", "ArrowRight", 39);
    await waitFor(renderer, `${element(row("aa-branch"))}?.getAttribute('aria-expanded')==='true'`);
    await key("ArrowRight", "ArrowRight", 39);
    await waitFor(renderer, 'document.activeElement?.getAttribute("aria-level")==="2"');
    const childFocus = await renderer.evaluate('({id:document.activeElement.dataset.treeId,title:document.activeElement.title,role:document.activeElement.getAttribute("role")})');
    assert.ok(childFocus.id.endsWith("child.ts"));
    assert.equal(childFocus.role, "treeitem");
    await key("Enter", "Enter", 13);
    await waitFor(renderer, `document.querySelector('.workspace-files .editor-textarea')?.value===${q(childText)}`);
    await key("ArrowLeft", "ArrowLeft", 37);
    await waitFor(renderer, `document.activeElement===${element(row("aa-branch"))}`);
    await key("ArrowDown", "ArrowDown", 40);
    await waitFor(renderer, 'document.activeElement?.getAttribute("aria-level")==="2"');
    await key("ArrowUp", "ArrowUp", 38);
    await waitFor(renderer, `document.activeElement===${element(row("aa-branch"))}`);
    receipt.checks.push({ name: "native-nested-keyboard-and-editor", childFocus, editorText: childText, parentReturn: true });
    await capture("inspira-file-tree-keyboard-opened-child");
    if (folderOnly) return receipt;

    setStage("Inspira file tree: root continuation via End and Enter");
    await key("End", "End", 35);
    await waitFor(renderer, 'document.activeElement?.dataset.treePage==="."');
    const pageBefore = await renderer.evaluate('({id:document.activeElement.dataset.treeId,text:document.activeElement.textContent.trim(),mounted:document.querySelectorAll(".file-tree .tree-row").length})');
    await key("Enter", "Enter", 13);
    await waitFor(renderer, `!${element(`${tree} .tree-row[data-tree-page="."]`)}`);
    await key("End", "End", 35);
    await waitFor(renderer, 'document.activeElement?.title==="root-139.ts"');
    await key("Enter", "Enter", 13);
    const lastText = "export const root139 = 'synthetic-tree-139';\n";
    await waitFor(renderer, `document.querySelector('.workspace-files .editor-textarea')?.value===${q(lastText)}`);
    const pageAfter = await renderer.evaluate(`({last:document.activeElement.title,mounted:document.querySelectorAll(${q(`${tree} .tree-row`)}).length,
      tabStops:[...document.querySelectorAll(${q(`${tree} .tree-row`)})].filter(row=>row.tabIndex===0).length,
      overflow:document.documentElement.scrollWidth>innerWidth+1})`);
    assert.ok(pageAfter.mounted < 142, "Continuation must not disable virtualization");
    assert.equal(pageAfter.tabStops, 1);
    assert.equal(pageAfter.overflow, false);
    await key("Home", "Home", 36);
    await waitFor(renderer, 'document.activeElement?.title==="aa-branch"');
    receipt.checks.push({ name: "natural-root-page-and-virtualized-endpoints", before: pageBefore, after: pageAfter, lastText });
    await capture("inspira-file-tree-page-endpoint");

    setStage("Inspira Text Highlight: real command palette search");
    await key("p", "KeyP", 80, 10);
    await waitFor(renderer, 'Boolean(document.querySelector(".command-palette input"))');
    await renderer.send("Input.insertText", { text: "设置" });
    await waitFor(renderer, 'document.querySelector(".command-palette input")?.value==="设置"&&Boolean(document.querySelector(".command-palette__match"))');
    const highlight = await renderer.evaluate(`({query:document.querySelector('.command-palette input').value,
      matches:[...document.querySelectorAll('.command-palette__match')].map(node=>({tag:node.tagName,text:node.textContent,
        background:getComputedStyle(node).backgroundColor,color:getComputedStyle(node).color})),
      value:document.querySelector('.command-palette input').value})`);
    assert.ok(highlight.matches.length > 0 && highlight.matches.every(match => match.text === "设置"));
    await capture("inspira-text-highlight-natural-command-search");
    await key("Escape", "Escape", 27);
    await waitFor(renderer, '!document.querySelector(".command-palette")');
    receipt.checks.push({ name: "natural-command-search-highlight", highlight });
    await sleep(100);
  } finally {
    const pendingTrust = await renderer.evaluate('document.querySelector(".mingshen-dialog[role=alertdialog] #mingshen-dialog-title")?.textContent.trim()==="是否信任此工作目录"');
    if (pendingTrust) {
      await pointerClick(renderer, '[...document.querySelectorAll(".mingshen-dialog[role=alertdialog] button")].find(button=>button.textContent.trim()==="暂不信任")');
      await waitFor(renderer, '!document.querySelector(".mingshen-dialog[role=alertdialog]")');
      receipt.trustModalDismissedAfterFailure = true;
    }
    if (dialogFixtureInstalled) {
      await verifyMain();
      receipt.dialog = await main.evaluate(`(()=>{if(process.pid!==${pid})throw new Error('Directory chooser restore ownership changed');
        const fixture=globalThis.__materialWorkspaceDialog;fixture.restore();return{calls:fixture.calls,restored:fixture.restored}})()`);
      assert.equal(receipt.dialog.restored, true);
      assert.equal(receipt.dialog.calls.length, 1);
    }
  }
  return receipt;
}
