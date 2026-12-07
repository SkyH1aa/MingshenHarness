import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export async function resizeOwnedSmokeViewport({ main, renderer, pid, nonceExpression, width, height }) {
  assert.ok(Number.isInteger(pid) && pid > 0, 'A verified owned process is required');
  assert.match(nonceExpression, /^(?:globalThis|window)\.__[A-Za-z][A-Za-z0-9_]*$/);
  assert.ok(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0);
  await renderer.send('Emulation.clearDeviceMetricsOverride');
  const url = await renderer.evaluate('location.href');
  const parsed = new URL(url);
  assert.equal(parsed.protocol, 'file:');
  assert.ok(parsed.pathname.endsWith('/renderer/index.html') && !parsed.searchParams.get('surface'));
  const nonce = await renderer.evaluate(nonceExpression);
  assert.ok(typeof nonce === 'string' && nonce.length > 0 && nonce.length <= 256, 'Renderer nonce is required');
  const q = JSON.stringify;
  let windowId;
  const inspectNative = async (resize = false) => {
    const native = await main.evaluate(`(async()=>{
    if(process.pid!==${pid})throw new Error('Native viewport PID changed');
    const {BrowserWindow,screen}=process.getBuiltinModule('module').createRequire(${q(resolve('apps/desktop/package.json'))})('electron');
    const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${q(url)});
    if(windows.length!==1)throw new Error('Native viewport requires one exact renderer URL');
    const window=windows[0];
    if(${windowId ?? 'null'}!==null&&window.id!==${windowId ?? 'null'})throw new Error('Native viewport window identity changed');
    if(await window.webContents.executeJavaScript(${q(nonceExpression)})!==${q(nonce)})throw new Error('Native viewport renderer nonce changed');
    ${resize ? `if(window.isFullScreen())window.setFullScreen(false);
      if(window.isMaximized())window.unmaximize();
      if(window.isMinimized())window.restore();
      window.show();window.focus();
      const before=window.getBounds(),content=window.getContentBounds(),workArea=screen.getDisplayMatching(before).workArea;
      const maxWidth=workArea.width-(before.width-content.width),maxHeight=workArea.height-(before.height-content.height);
      if(maxWidth<800||maxHeight<600)throw new Error('Display cannot fit the native product minimum');
      const applied={width:Math.min(Math.max(800,${width}),maxWidth),height:Math.min(Math.max(600,${height}),maxHeight)};
      window.setContentSize(applied.width,applied.height);
      const fitted=window.getBounds();
      window.setPosition(Math.round(workArea.x+(workArea.width-fitted.width)/2),Math.round(workArea.y+(workArea.height-fitted.height)/2));` : ''}
    const bounds=window.getBounds(),display=screen.getDisplayMatching(bounds);
    return{pid:process.pid,windowId:window.id,url:window.webContents.getURL(),requested:{width:${width},height:${height}},
      ${resize ? 'applied,' : ''}
      workArea:display.workArea,scaleFactor:display.scaleFactor,webContentsId:window.webContents.id,zoomFactor:window.webContents.getZoomFactor(),
      content:window.getContentBounds(),contentSize:window.getContentSize(),layout:window.contentView.getBounds(),bounds};
  })()`);
    assert.equal(native.pid, pid);
    assert.equal(native.url, url);
    assert.ok(Number.isInteger(native.windowId) && native.windowId > 0, 'Native window identity is required');
    assert.ok(Number.isInteger(native.webContentsId) && native.webContentsId > 0, 'Native web contents identity is required');
    if (windowId === undefined) windowId = native.windowId;
    assert.equal(native.windowId, windowId, 'Native viewport window identity changed');
    return native;
  };
  const initial = await inspectNative(true);
  const chromeWidth = Math.max(0, initial.bounds.width - initial.content.width);
  const chromeHeight = Math.max(0, initial.bounds.height - initial.content.height);
  const targetViewport = {
    width: Math.min(Math.max(800, width), initial.workArea.width - chromeWidth),
    height: Math.min(Math.max(600, height), initial.workArea.height - chromeHeight),
  };
  const deadline = Date.now() + 5000;
  const samples = [];
  const corrections = [];
  let lastBoundsRequest;
  let native;
  let viewport;
  let previous;
  let stableSamples = 0;
  let attempts = 0;
  do {
    const before = await inspectNative();
    viewport = await renderer.evaluate('({width:innerWidth,height:innerHeight,devicePixelRatio})');
    native = await inspectNative();
    assert.equal(native.webContentsId, initial.webContentsId, 'Native viewport web contents changed');
    // The local native View is the layout authority. Screen-coordinate rectangles
    // can round differently at fractional Windows DPI, and resize delivery is async.
    const aligned = isDeepStrictEqual(before, native) &&
      viewport.width === native.layout.width && viewport.height === native.layout.height;
    stableSamples = aligned ? (previous && isDeepStrictEqual(previous, { native, viewport }) ? stableSamples + 1 : 1) : 0;
    previous = aligned ? { native, viewport } : undefined;
    attempts++;
    samples.push({ before, viewport, after: native, aligned, stableSamples });
    if (samples.length > 8) samples.shift();
    const matchesTarget = viewport.width === targetViewport.width && viewport.height === targetViewport.height;
    if (aligned && stableSamples >= 2 && !matchesTarget) {
      if (corrections.length >= 4)
        throw new Error(`Native viewport could not reach the requested CSS dimensions ${q(targetViewport)}: ${q({ corrections, samples })}`);
      const maxWidth = native.workArea.width;
      const maxHeight = native.workArea.height;
      const nextWidth = Math.min(maxWidth, Math.max(1,
        (lastBoundsRequest?.width ?? targetViewport.width) + (lastBoundsRequest ? targetViewport.width - viewport.width : 0)));
      const nextHeight = Math.min(maxHeight, Math.max(1,
        (lastBoundsRequest?.height ?? targetViewport.height) + (lastBoundsRequest ? targetViewport.height - viewport.height : 0)));
      if (nextWidth === native.bounds.width && nextHeight === native.bounds.height)
        throw new Error(`Native viewport correction is blocked by display bounds: ${q({ targetViewport, viewport, native })}`);
      const correction = await main.evaluate(`(async()=>{
        if(process.pid!==${pid})throw new Error('Native viewport correction PID changed');
        const {BrowserWindow,screen}=process.getBuiltinModule('module').createRequire(${q(resolve('apps/desktop/package.json'))})('electron');
        const windows=BrowserWindow.getAllWindows().filter(window=>!window.isDestroyed()&&window.webContents.getURL()===${q(url)});
        if(windows.length!==1)throw new Error('Native viewport correction requires one exact renderer URL');
        const window=windows[0];
        if(window.id!==${windowId})throw new Error('Native viewport correction window identity changed');
        if(await window.webContents.executeJavaScript(${q(nonceExpression)})!==${q(nonce)})throw new Error('Native viewport correction renderer nonce changed');
        const before=window.getContentSize();
        if(before[0]!==${native.contentSize[0]}||before[1]!==${native.contentSize[1]})throw new Error('Native viewport changed before correction');
        const minimumSize=window.getMinimumSize();
        window.setMinimumSize(1,1);
        const workArea=screen.getDisplayMatching(window.getBounds()).workArea;
        const requestedBounds={x:Math.round(workArea.x+(workArea.width-${nextWidth})/2),y:Math.round(workArea.y+(workArea.height-${nextHeight})/2),width:${nextWidth},height:${nextHeight}};
        try{window.setBounds(requestedBounds)}finally{window.setMinimumSize(minimumSize[0],minimumSize[1])}
        const bounds=window.getBounds(),content=window.getContentBounds();
        return{pid:process.pid,windowId:window.id,requestedBounds,minimumSizeBefore:minimumSize,before,contentSize:window.getContentSize(),content,bounds};
      })()`);
      assert.equal(correction.pid, pid);
      assert.equal(correction.windowId, windowId);
      corrections.push({ beforeViewport: viewport, targetViewport, ...correction });
      lastBoundsRequest = { width: nextWidth, height: nextHeight };
      stableSamples = 0;
      previous = undefined;
      await new Promise(done => setTimeout(done, 40));
      continue;
    }
    if (stableSamples >= 2 && matchesTarget) break;
    await new Promise(done => setTimeout(done, 40));
  } while (Date.now() < deadline);
  assert.ok(stableSamples >= 2 && viewport.width === targetViewport.width && viewport.height === targetViewport.height,
    `Actual viewport and native local layout must match the requested CSS dimensions in two stable samples: ${q({ targetViewport, corrections, samples })}`);
  assert.equal(viewport.width, native.layout.width, 'Actual innerWidth must match native local layout width');
  assert.equal(viewport.height, native.layout.height, 'Actual innerHeight must match native local layout height');
  assert.ok(viewport.devicePixelRatio > 0);
  assert.ok(native.bounds.x >= native.workArea.x && native.bounds.y >= native.workArea.y &&
    native.bounds.x + native.bounds.width <= native.workArea.x + native.workArea.width &&
    native.bounds.y + native.bounds.height <= native.workArea.y + native.workArea.height,
  'Actual native window must fit the display work area');
  return { ...native, viewport, targetViewport, corrections,
    stabilization: { attempts, stableSamples, samples },
    boundary: 'Native BrowserWindow content size is clamped to the actual display and product minimum, then calibrated against the measured renderer CSS viewport. Two stable before/renderer/after samples strictly match inner dimensions to the owned content View local layout and the available requested dimensions; screen-coordinate content bounds and actual work-area fit are recorded independently. Native DPR is not emulated; requested sub-minimum sizes are not mobile-viewport coverage.' };
}

export async function captureNativeSmokeScreenshot(renderer) {
  const viewport = await renderer.evaluate('({width:innerWidth,height:innerHeight,devicePixelRatio})');
  assert.ok(viewport.width > 0 && viewport.height > 0 && viewport.devicePixelRatio > 0);
  const image = await renderer.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false,
    clip: { x: 0, y: 0, width: viewport.width, height: viewport.height, scale: 1 / viewport.devicePixelRatio } });
  const bytes = Buffer.from(image.data, 'base64');
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), viewport.width, 'Screenshot width must match actual native CSS coordinates');
  assert.equal(bytes.readUInt32BE(20), viewport.height, 'Screenshot height must match actual native CSS coordinates');
  return { ...image, viewport };
}
