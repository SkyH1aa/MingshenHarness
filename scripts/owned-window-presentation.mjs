import assert from "node:assert/strict";

export function createOwnedWindowPresentation({ enabled, getMain, getRenderer, getPid, verify, requireBase, nonceExpression }) {
  const receipt = {
    enabled, original: null, actions: [],
    boundary: "Optional source-smoke presentation control only: the exact PID, profile, renderer URL and nonce are verified before temporarily keeping the synthetic window on top. Native visibility is never emulated; the original always-on-top state is restored before normal quit.",
  };

  async function inspect(action, mutate = false) {
    await verify();
    const url = await getRenderer().evaluate("location.href");
    const parsed = new URL(url);
    assert.equal(parsed.protocol, "file:", "Owned presentation requires the verified file renderer");
    assert.ok(parsed.pathname.endsWith("/renderer/index.html"), "Unexpected owned presentation renderer");
    const saved = receipt.original;
    const value = await getMain().evaluate(`(async()=>{
      if(process.pid!==${getPid()})throw new Error('Owned presentation PID changed');
      const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${requireBase})('electron');
      const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${JSON.stringify(url)});
      if(windows.length!==1)throw new Error('Owned presentation requires one exact renderer URL');
      const window=windows[0],saved=${JSON.stringify(saved)};
      if(saved&&window.id!==saved.windowId)throw new Error('Owned presentation window identity changed');
      if(!await window.webContents.executeJavaScript(${JSON.stringify(nonceExpression())}))throw new Error('Owned presentation nonce changed');
      if(${mutate}){
        if(${JSON.stringify(action)}==='isolate'){
          window.setAlwaysOnTop(true,'floating');if(window.isMinimized())window.restore();window.show();window.focus();
        }else if(${JSON.stringify(action)}==='restore'){
          if(!saved)throw new Error('Missing original owned presentation state');window.setAlwaysOnTop(saved.alwaysOnTop);
        }else throw new Error('Unknown owned presentation action');
      }
      return{action:${JSON.stringify(action)},at:Date.now(),pid:process.pid,windowId:window.id,url:window.webContents.getURL(),
        alwaysOnTop:window.isAlwaysOnTop(),visible:window.isVisible(),minimized:window.isMinimized(),focused:window.isFocused(),bounds:window.getBounds()};
    })()`);
    assert.equal(value.pid, getPid());
    assert.equal(value.url, url);
    return value;
  }

  async function apply() {
    if (!enabled) return;
    assert.equal(receipt.original, null, "Owned presentation must only be initialized once");
    receipt.original = await inspect("original");
    const result = await inspect("isolate", true);
    receipt.actions.push(result);
    assert.equal(result.alwaysOnTop, true);
    assert.equal(result.visible, true);
    assert.equal(result.minimized, false);
  }

  async function restore() {
    if (!enabled || !receipt.original) return;
    const result = await inspect("restore", true);
    receipt.actions.push(result);
    assert.equal(result.alwaysOnTop, receipt.original.alwaysOnTop, "Owned always-on-top state was not restored");
  }

  return { receipt, apply, restore };
}
