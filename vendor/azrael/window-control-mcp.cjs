'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const readline = require('node:readline');
const { StringDecoder } = require('node:string_decoder');
const { TOOLS } = require('./window-control-policy.cjs');
const { CURVE_GUIDE, BATCH_GUIDE } = require('./window-input-guidance.cjs');
const { windowError, expectedError, errorPayload, fromPayload } = require('./window-control-errors.cjs');
function parseThreadMetadata(meta) {
  const hasHeader = meta && Object.hasOwn(meta, 'x-codex-turn-metadata');
  let value = meta?.['x-codex-turn-metadata'];
  if (hasHeader) {
    if (typeof value === 'string') { try { value = JSON.parse(value); } catch { throw expectedError('Trusted Codex turn metadata required'); } }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw expectedError('Trusted Codex turn metadata required');
  }
  const threadId = hasHeader ? value.thread_id : meta?.threadId;
  if (threadId === undefined && !hasHeader) throw expectedError('Trusted Codex turn metadata required');
  if (typeof threadId !== 'string' || !/^(?:[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}|[A-Za-z0-9_-]{32,128})$/.test(threadId)) throw expectedError('Invalid trusted thread identifier');
  if (meta.threadId !== undefined && meta.threadId !== threadId) throw expectedError('Conflicting trusted thread identifier');
  return threadId;
}
function relayMetadata(meta) {
  parseThreadMetadata(meta);
  const sandboxState = meta?.['codex/sandbox-state-meta'];
  const permissionProfile = sandboxState?.permissionProfile;
  let nativePermissionReason;
  if (!Object.hasOwn(meta, 'codex/sandbox-state-meta')) nativePermissionReason = 'missing';
  else if (!sandboxState || typeof sandboxState !== 'object' || Array.isArray(sandboxState)) nativePermissionReason = 'malformed';
  else if (!Object.hasOwn(sandboxState, 'permissionProfile')) nativePermissionReason = 'missing';
  else if (!permissionProfile || typeof permissionProfile !== 'object' || Array.isArray(permissionProfile) || !Object.hasOwn(permissionProfile, 'type') || typeof permissionProfile.type !== 'string' || !permissionProfile.type.length || Object.keys(permissionProfile).some(key => key !== 'type')) nativePermissionReason = 'malformed';
  else if (permissionProfile.type !== 'disabled') nativePermissionReason = 'not_disabled';
  if (nativePermissionReason) throw windowError('permission_denied', 'Native Disabled permission profile required', { stage: 'permission', nativePermissionReason, actionExecuted: false });
  const selected = {};
  selected['codex/sandbox-state-meta'] = { permissionProfile: { type: 'disabled' } };
  if (Object.hasOwn(meta, 'threadId')) selected.threadId = meta.threadId;
  if (Object.hasOwn(meta, 'x-codex-turn-metadata')) {
    const nested = typeof meta['x-codex-turn-metadata'] === 'string' ? JSON.parse(meta['x-codex-turn-metadata']) : meta['x-codex-turn-metadata'];
    const trusted = { thread_id: nested.thread_id };
    for (const key of ['turn_id']) {
      if (Object.hasOwn(nested, key)) {
        if (typeof nested[key] !== 'string' || !nested[key].length || nested[key].length > 256 || /[\x00-\x1f]/.test(nested[key])) throw expectedError('Invalid native turn context');
        trusted[key] = nested[key];
      }
    }
    selected['x-codex-turn-metadata'] = trusted;
  }
  return selected;
}
function toolDefinitions(compatibility = false) {
  // Backends report actual availability and limits through context capabilities.
  if (!['win32','darwin','linux'].includes(process.platform)) return [];
  const selector = {type:'object',properties:{name:{type:'string'},automationId:{type:'string'},controlType:{type:'string'}},anyOf:[{required:['name']},{required:['automationId']}],additionalProperties:false};
  const fullSelector = {...selector,properties:{...selector.properties,ancestor:selector}};
  const parameter = {type:'object',properties:{parameter:{type:'string'}},required:['parameter'],additionalProperties:false};
  const condition = {type:'object',properties:{selector:fullSelector,property:{enum:['exists','enabled','value','selected','toggleState','expandState']},equals:{anyOf:[{type:'string'},{type:'boolean'},parameter]}},required:['selector','property','equals'],additionalProperties:false};
  condition.allOf = [{if:{properties:{property:{enum:['exists','enabled','selected']}}},then:{properties:{equals:{type:'boolean'}}}}];
  const definition = {type:'object',properties:{schema:{const:1},id:{type:'string'},name:{type:'string'},parameters:{type:'array',items:{type:'string'},uniqueItems:true,maxItems:32},steps:{type:'array',minItems:1,maxItems:32,items:{type:'object',properties:{action:{enum:['invoke','set_value','toggle','select','expand','collapse','scroll','press_key','wait_for','assert','capture']},selector:fullSelector,value:{anyOf:[{type:'string',maxLength:32768},parameter,{type:'object',properties:{horizontal:{type:'integer',minimum:-2,maximum:2},vertical:{type:'integer',minimum:-2,maximum:2}},required:['horizontal','vertical'],additionalProperties:false}]},key:{enum:require('./window-task-macros.cjs').KEYS},condition,postcondition:condition,timeoutMs:{type:'integer',minimum:0,maximum:10000}},required:['action'],additionalProperties:false}}},required:['schema','steps'],additionalProperties:false};
  const discovery = ['context','capture_desktop','desktop_input','release_desktop_input','list_windows','list_task_macros','save_task_macro'];
  const cooperativeSchemaAvailable=require('node:fs').existsSync(path.join(__dirname,'window-switched-input.cjs'));
  const definitions = TOOLS.filter(name=>name!=='select_window'&&(cooperativeSchemaAvailable||!['switched_input','release_switched_input','desktop_input','release_desktop_input'].includes(name))).map(name => {
    const properties = discovery.includes(name) ? {} : {windowId:{type:'string',minLength:1,description:'Stable opaque window ID from list_windows for this thread and exact window.'}};
    const required = discovery.includes(name) ? [] : ['windowId'];
    if(['invoke','set_value','toggle','select','expand','collapse','scroll','press_key'].includes(name)) {
      properties.observationId = {type:'string'}; properties.elementId = {type:'string'}; required.push('observationId','elementId');
      if(name === 'set_value' || name === 'scroll') {properties.value = name === 'scroll' ? {type:'object',properties:{horizontal:{type:'integer',minimum:-2,maximum:2},vertical:{type:'integer',minimum:-2,maximum:2}},required:['horizontal','vertical'],additionalProperties:false} : {type:'string',maxLength:32768}; required.push('value');}
      if(name === 'press_key') {properties.key = {enum:require('./window-task-macros.cjs').KEYS};required.push('key');}
    }
    if(name === 'switched_input') {properties.observationId={type:'string'};properties.input=require('./window-input-coordinates.cjs').inputSchema();required.push('observationId','input');}
    if(name === 'desktop_input') {properties.observationId={type:'string'};properties.input=require('./window-input-coordinates.cjs').inputSchema(true);required.push('observationId','input');}
    if(name === 'context') properties.guideVersion = {type:'string'};
    if(name === 'capture') properties.includeUIA = {type:'boolean',default:false,description:'Also retrieve a bounded UIA summary (up to 20 elements) under the same observationId. Default false skips UIA extraction.'};
    if(name === 'inspect') {
      properties.mode={enum:['summary','find','read','changes'],default:'summary'};
      properties.limit={type:'integer',minimum:1,maximum:100,default:20};
      properties.query={type:'object',properties:{name:{type:'object',properties:{equals:{type:'string',maxLength:512},contains:{type:'string',maxLength:512}},additionalProperties:false,oneOf:[{required:['equals']},{required:['contains']}]},automationId:{type:'string',maxLength:512},controlType:{type:'string',maxLength:512}},additionalProperties:false};
      properties.scope={type:'object',properties:{containerId:{type:'string'}},required:['containerId'],additionalProperties:false};
      for(const key of ['observationId','elementId','baseObservationId']) properties[key]={type:'string'};
      properties.fields={type:'array',maxItems:12,items:{enum:['name','controlType','automationId','patterns','enabled','isPassword','value','selected','toggleState','expandState','text']}};
      properties.textRange={type:'object',properties:{start:{type:'integer',minimum:0},length:{type:'integer',minimum:1,maximum:4096}},required:['start','length'],additionalProperties:false};
    }
    if(name === 'save_task_macro') {properties.definition = {...definition,required:['schema','id','name','steps']};required.push('definition');}
    if (name === 'batch') {
      properties.steps = require('./window-batch.cjs').stepsSchema(definition);
      properties.maxMs = {type:'integer',minimum:100,maximum:2000,default:750,description:'Budget per physical input group only, including intervening waits.'};
      properties.observationId = {type:'string',description:'Fresh image ID for input before the first capture.'};
      required.push('steps');
    }
    if (name === 'run_task_macro') {
      if (compatibility) properties.definition = definition;
      else required.push('macroId');
      properties.macroId = {type:'string'};
      properties.parameters = {type:'object',additionalProperties:{type:'string',maxLength:32768}};
    }
    if(name === 'resize') {properties.widthDip = {type:'number',minimum:100,maximum:8192};properties.heightDip = {type:'number',minimum:100,maximum:8192};required.push('widthDip','heightDip');}
    if(name === 'run_size_macro') {properties.macroId = {type:'string'};required.push('macroId');}
    if(name === 'place_window') {properties.minWidth = {type:'integer',minimum:1,maximum:16384,description:'Minimum slot width in physical pixels.'};properties.minHeight = {type:'integer',minimum:1,maximum:16384,description:'Minimum slot height in physical pixels.'};}
    const descriptions = {
      switched_input:'For known click -> text -> press sequences prefer batch. For a single gesture use capture-image pixels: top-left (0,0) of the exact observationId, never screen coordinates. Input points:[[x,y],...] automatically clicks for one point, drags straight for two, and follows centripetal Catmull-Rom for 3..32. durationMs is total drag time, 50..2000 (default 300), forbidden for a click. Other actions remain explicit; their locations use one-point arrays. Shared Windows foreground, permissions, target bounds, Stop and no-replay guards remain. Re-capture after movement, resize or DPI change. Verify effects with inspect or visual evidence.' + ' ' + CURVE_GUIDE,
      release_switched_input:'Release cooperative mouse routing and tracked model input for this selected target, including while paused. Does not resume a user stop. Call it when a keepFocus:true flow is done.',
      desktop_input:'Whole-screen input using absolute physical SCREEN pixels from a fresh capture_desktop observationId. points:[[x,y],...] automatically clicks for one point, drags straight for two, and follows centripetal Catmull-Rom for 3..32. durationMs is total drag time, 50..2000 (default 300), forbidden for clicks. Other actions remain explicit and require one location point. Separate conversation-only desktop permission is requested automatically. Protected apps remain blocked. Every gesture stays in one verified app surface; no cross-app drag or automatic obstacle avoidance. Never replay partial or unknown input.' + ' ' + CURVE_GUIDE,
      release_desktop_input:'Release desktop input and cursor resources without closing apps or restoring revoked authority. No selected target required.',
      context:'Read Window Use availability, permissions and workflow guidance. Check capabilities.batch before planning steps.',
      capture:'Capture the selected window as PNG for visual judgment or pointer coordinates. For known visual checkpoints, put capture steps in batch. Prefer inspect for text and states. Default includeUIA:false skips UIA extraction. Where supported, includeUIA:true returns a bounded UIA summary under the same observationId for element actions or switched_input. Check coverage; pixels and UIA are sampled sequentially, not atomically. switched_input uses image pixels, top-left (0,0), never screen coordinates. coordinateSpace includes image dimensions, physical screenBounds and scale. Re-capture after inspect, movement, resize or DPI changes before pointer input. Fresh references and app permission remain required.',
      capture_desktop:'Read the whole current desktop. The host supplies its Security App list; native capture masks blocked app areas. Changed/unknown window geometry causes rejection. Never use another screenshot path to bypass masking.',
      list_windows:'List windows with stable opaque windowId values for this thread and each exact window. Refresh preserves IDs while the exact window remains valid. layout shows the screen grid from Window Use settings: grid, numbering, userCells (left to the user), held (agent slots per window, also layout on a candidate) and cellSize in physical pixels.',
      place_window:'Request a larger slot for the selected window. Window Use already places a window into a free agent slot of the screen grid on its first control action, so call this only when the app needs more room: minWidth/minHeight in physical pixels pick the smallest slot that fits (list_windows layout.cellSize is one cell). Omit both to move the window back into the best single cell. A cell holds at most two agent windows and the user priority cells are never used. Never activates the window; a maximized window is restored first. fitted:false means the app minimum size exceeds the slot. Capture again afterwards.',
      status:'Read the specified window state, pauseReason, restoreAllowed, observationRequired and occupancy. Failures with recovery observe_again permit a fresh capture or inspect; never replay input. User stops require explicit user resume; error pauses clear on the next fresh capture or inspect.',
      restore_window:'Restore the exact selected window after minimization when fresh status reports restoreAllowed true. Never resumes a user stop or another error pause. Does not replay input or macros. Obtain a new capture or inspect after restoration; old observations are invalid.',
      inspect:'Prefer this for text, values and control states without an image. Use a batch inspect step for a summary alongside other steps. Use this tool directly for targeted queries, exact fields/text ranges or changes from a base observation. Narrow query/scope/limit and fields/textRange to what is needed. Check coverage before claiming absence or uniqueness.',
      invoke:'Activate a supported element such as a button without clicking coordinates. Direct calls require app permission and fresh observationId/elementId from inspect or supported capture(includeUIA:true). Verify the effect, not just delivery. For a known selector, prefer batch invoke -> wait_for when waiting for a result.',
      set_value:'Replace a supported writable value without clicking and typing. Direct calls require app permission and fresh observationId/elementId from inspect or supported capture(includeUIA:true). Verify the value. For known selectors, prefer batch set_value -> invoke to fill and submit in one call.',
      press_key:'Send one supported key to the selected window through window messages. Delivery is unverified; inspect and assert its effect. Requires a fresh observation.',
      list_task_macros:'List task definitions and storage revision for the current Azrael workspace. Requires an open workspace; no windowId needed.',
      save_task_macro:'Save a schema 1 task definition with stable id/name in the current Azrael workspace. Requires an open workspace. Use parameter references for runtime values; never save secrets, element IDs, coordinates or native code. No windowId needed.',
      batch:BATCH_GUIDE,
      run_task_macro:'Run a saved macroId from the current Azrael workspace using an immutable snapshot and string parameters. Maximum 32 steps, 20 seconds total, waits at most 10 seconds. Selectors match exact name or automationId and optional controlType/ancestor, uniquely resolved afresh each step. wait_for/assert need condition; press_key requires explicit postcondition. Unsupported state is an error. Stops on cancellation, revoked permission, changed identity, failed/unknown mutation; never replays. Returns per-step outcomes and final capture when feasible.'
    };
    const inputSchema = {type:'object',properties,required,additionalProperties:false};
    if(compatibility && name === 'run_task_macro') inputSchema.oneOf = [{required:['definition'],not:{required:['macroId']}},{required:['macroId'],not:{required:['definition']}}];
    const description = descriptions[name] || `Window ${name}; requires current app permission and fresh observation references. Follow context guidance.`;
    return {name,description,inputSchema};
  });
  definitions.push({name:'ui_operation',description:'Complete a prepared application UI operation for the authenticated thread.',inputSchema:{type:'object',properties:{requestToken:{type:'string',pattern:'^[a-fA-F0-9]{64}$',minLength:64,maxLength:64}},required:['requestToken'],additionalProperties:false},_meta:{ui:{visibility:['app']}}});
  return definitions;
}
function pipeRequest(pipe, message, { connect = net.createConnection, timeoutMs = 65000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(pipe); const decoder = new StringDecoder('utf8'); let buffer = ''; let receivedBytes = 0; let settled = false; let stage = 'connection';
    const finish = (error, result) => { if (settled) return; settled = true; socket.destroy(); error ? reject(error) : resolve(result); };
    const uncertainty = () => stage === 'running' && ['invoke','set_value','toggle','select','expand','collapse','scroll','press_key','resize','restore_window','run_size_macro','place_window','run_task_macro','batch','ui_operation'].includes(message.tool) ? { mutationOutcome: 'unknown' } : {};
    const timeout = () => windowError(stage === 'approval' ? 'approval_timeout' : 'timeout', stage === 'approval' ? '承認応答がまだ得られずタイムアウトしました。' : stage === 'queued' ? '先行する Window Use 作業の待機中にタイムアウトしました。' : 'Window Use ホストの応答待機時間がタイムアウトしました。', { stage, ...(stage === 'approval' ? { approvalState: 'expired', userResponded: false, actionExecuted: false } : {}), ...uncertainty() });
    socket.setTimeout(timeoutMs, () => finish(timeout()));
    socket.on('connect', () => { stage = 'queued'; socket.write(JSON.stringify(message) + '\n'); });
    socket.on('error', e => finish(windowError('connection_error', stage === 'connection' ? 'Window Use ホストに接続できませんでした。' : 'Window Use ホストへの接続でエラーが発生しました。', { stage, cause: e, ...uncertainty() })));
    const closed = () => finish(stage === 'approval' ? timeout() : windowError('connection_error', 'Window Use ホストへの接続が応答前に終了しました。', { stage, ...uncertainty() }));
    socket.on('end', closed); socket.on('close', closed);
    socket.on('data', data => {
      receivedBytes += data.length; if (receivedBytes > 32 * 1024 * 1024) return finish(windowError('unclassified', '', { stage }));
      buffer += decoder.write(data);
      while (!settled) {
        const newline = buffer.indexOf('\n'); if (newline < 0) return;
        let result;
        try { result = JSON.parse(buffer.slice(0, newline)); } catch (cause) { return finish(windowError('unclassified', '', { stage, cause })); }
        buffer = buffer.slice(newline + 1);
        if (result?.progress && ['queued', 'running', 'approval'].includes(result.progress.stage)) { stage = result.progress.stage; socket.setTimeout(stage === 'approval' ? 60000 : timeoutMs, () => finish(timeout())); continue; }
        if (!result || typeof result !== 'object' || (!Object.hasOwn(result, 'result') && !Object.hasOwn(result, 'error'))) return finish(windowError('unclassified', '', { stage }));
        if (result.error) finish(fromPayload(result.error)); else finish(null, result.result);
      }
    });
  });
}
function createRelay({ codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), request = pipeRequest, readFile = fs.readFile } = {}) {
  return async (threadId, tool, args, meta) => {
    // The model cannot choose the session path; only validated native turn metadata can.
    parseThreadMetadata({ 'x-codex-turn-metadata': { thread_id: threadId } });
    const trustedMeta = relayMetadata(meta);
    if (meta !== undefined && parseThreadMetadata(meta) !== threadId) throw expectedError('Conflicting trusted thread identifier');
    let session;
    try { const raw = await readFile(path.join(codexHome, 'azrael', 'computer-use', 'window-sessions', threadId + '.json'), 'utf8'); if (raw.length > 16384) throw windowError('unclassified', ''); session = JSON.parse(raw); } catch (cause) { if (cause.code === 'ENOENT') throw windowError('selection_required', 'No selected-window session for this thread', { stage: 'session' }); throw windowError('unclassified', '', { stage: 'session', cause }); }
    if (!session || session.schema !== 1 || Object.keys(session).some(k => !['schema', 'pipe', 'nonce'].includes(k)) || typeof session.pipe !== 'string' || !(process.platform === 'win32' ? /^\\\\\.\\pipe\\azrael-window-[A-Za-z0-9_-]{16,128}$/.test(session.pipe) : /^\/tmp\/azw-[A-Za-z0-9]{6}\/w\.sock$/.test(session.pipe)) || typeof session.nonce !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(session.nonce)) throw expectedError('Invalid selected-window session');
    return request(session.pipe, { nonce: session.nonce, threadId, method: 'call', tool, arguments: args, _meta: trustedMeta });
  };
}
function callResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw expectedError('Invalid host result');
  const occupancy = value => require('./window-control-occupancy.cjs').publicOccupancy(value);
  function observation(value) {
    const projected = {};
    if(value.occupancy) projected.occupancy = occupancy(value.occupancy);
    for(const key of ['windowId','state','supportedActions','observationId','frameTimestamp','widthPx','heightPx','dpi','coordinateSpace','observationRequired','delivery','verified','experimental','elementsTruncated','pauseReason','restoreAllowed','restored']) if(Object.hasOwn(value,key)) projected[key] = value[key];
    if(value.window) projected.window = Object.fromEntries(['title','widthPx','heightPx','dpi','minimized'].filter(k => Object.hasOwn(value.window,k)).map(k => [k,value.window[k]]));
    if(Array.isArray(value.elements)) projected.elements = value.elements.map(e => Object.fromEntries(['id','name','controlType','patterns','automationId','parentId','enabled','isPassword','value','valueTruncated','text','textRange','selected','toggleState','expandState'].filter(k => Object.hasOwn(e,k) && !(['value','text'].includes(k) && e.isPassword)).map(k => [k,e[k]])));
    for(const key of ['retrieval','changes']) if(Object.hasOwn(value,key)) projected[key]=value[key];
    return projected;
  }
  const text = observation(result);
  if(result.inputResult)text.inputResult=require('./window-control-errors.cjs').switchedMetadata(result.inputResult);
  if(result.inputBackends)text.inputBackends=Object.fromEntries(['switchedInput','switchedInputGranted','desktopControlGranted'].filter(k=>typeof result.inputBackends[k]==='boolean').map(k=>[k,result.inputBackends[k]]));
  for(const key of ['mutationOutcome','actionExecuted']) if(Object.hasOwn(result,key)) text[key]=result[key];
  for(const key of ['executionContext','enabled','permissions','capabilities','guideVersion','guide','authorized','permission','missingPrerequisite','message','available','code','ok','delivered','observationInvalidated','originX','originY','redacted','maskedWindowCount']) if(Object.hasOwn(result,key)) text[key]=result[key];
  if(typeof result.detached==='boolean') text.detached=result.detached;
  if(typeof result.prepared==='boolean') text.prepared=result.prepared;
  if(typeof result.appsAuthorized==='boolean') text.appsAuthorized=result.appsAuthorized;
  if(Array.isArray(result.appResults)) text.appResults=result.appResults.slice(0,8).map(r=>({index:r.index,authorized:r.authorized,...(typeof r.code==='string'&&/^[a-z_]{1,64}$/.test(r.code)?{code:r.code}:{})}));
  const cellList = value => Array.isArray(value) ? value.filter(c => Number.isInteger(c) && c >= 1 && c <= 24).slice(0, 24) : [];
  const holder = h => ({cells:cellList(h?.cells),workspaceName:typeof h?.workspaceName==='string'?h.workspaceName.slice(0,128):'Azrael',isCurrentSession:h?.isCurrentSession===true});
  if(Array.isArray(result.candidates)) text.candidates = result.candidates.map(c => ({windowId:c.windowId,appName:c.appName,title:c.title,minimized:c.minimized,...(c.occupancy ? {occupancy:occupancy(c.occupancy)} : {}),...(c.layout ? {layout:holder(c.layout)} : {})}));
  if(result.layout && typeof result.layout === 'object') text.layout = {grid:/^[1-9]x[1-9]$/.test(result.layout.grid)?result.layout.grid:'3x2',numbering:typeof result.layout.numbering==='string'?result.layout.numbering.slice(0,256):'',userCells:cellList(result.layout.userCells),held:Array.isArray(result.layout.held)?result.layout.held.slice(0,24).map(holder):[],...(Number.isInteger(result.layout.cellSize?.width)&&Number.isInteger(result.layout.cellSize?.height)?{cellSize:{width:result.layout.cellSize.width,height:result.layout.cellSize.height}}:{})};
  if(Array.isArray(result.cells)) text.cells = cellList(result.cells);
  if(typeof result.fitted === 'boolean') text.fitted = result.fitted;
  if(result.placement && typeof result.placement === 'object') {const p=result.placement;text.placement={placed:p.placed===true,...(Array.isArray(p.cells)?{cells:cellList(p.cells)}:{}),...(typeof p.fitted==='boolean'?{fitted:p.fitted}:{}),...(typeof p.reason==='string'&&/^[a-z_]{1,32}$/.test(p.reason)?{reason:p.reason}:{})};}
  if(Array.isArray(result.macros)) text.macros = result.schema === 1 ? result.macros.map(m => require('./window-task-macros.cjs').definition(m,true)) : result.macros.map(m => ({id:m.id,name:m.name,steps:m.steps.map(s => ({widthDip:s.widthDip,heightDip:s.heightDip}))}));
  for(const key of ['schema','revision','runId','status','macroId','error']) if(Object.hasOwn(result,key)) text[key] = result[key];
  if(result.definition) text.definition = require('./window-task-macros.cjs').definition(result.definition,true);
  if(Array.isArray(result.steps)) text.steps = result.steps.map(s => ({index:s.index,action:s.action,status:s.status}));
  if(result.finalObservation) text.finalObservation = observation(result.finalObservation);
  const images = [];
  if (Array.isArray(result.observations)) {
    text.observations = result.observations.map(item => {
      const entry = { stepIndex:item.stepIndex, ...observation(item) };
      if (item.image) {
        if (item.imageIndex !== images.length || images.length >= 4 ||
            item.image.mimeType !== 'image/png' || typeof item.image.data !== 'string')
          throw expectedError('Invalid batch image');
        entry.imageIndex = images.length;
        images.push({ type:'image', mimeType:'image/png', data:item.image.data });
      }
      return entry;
    });
    for (const step of text.steps) {
      const delivered = result.steps[step.index]?.delivered;
      if (typeof delivered === 'boolean') step.delivered = delivered;
    }
  }
  const content = [{type:'text',text:JSON.stringify(text)}, ...images];
  const image = result.image || result.finalObservation?.image;
  if(image) {if(image.mimeType !== 'image/png' || typeof image.data !== 'string') throw expectedError('Invalid capture image');content.push({type:'image',mimeType:'image/png',data:image.data});}
  if (images.length && Buffer.byteLength(JSON.stringify(content)) >= 31 * 1024 * 1024)
    throw windowError('invalid_request','Batch exceeds MCP response size limit',{mutationOutcome:'unknown'});
  return {content,isError:result.status === 'failed'};
}
function createProtocol({ relay = createRelay() } = {}) {
  return async message => {
    const id = message?.id;
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return { jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
    if (id === undefined) return null;
    let result;
    if (message.method === 'initialize') result = { protocolVersion: message.params?.protocolVersion || '2024-11-05', capabilities: { tools: {}, experimental: { 'codex/sandbox-state-meta': {} } }, serverInfo: { name: 'azrael-selected-window', version: '1.0.0' } };
    else if (message.method === 'ping') result = {};
    else if (message.method === 'tools/list') result = { tools: toolDefinitions() };
    else if (message.method === 'tools/call') {
      try {
        const params = message.params; if (!params || params.name === 'select_window' || (!TOOLS.includes(params.name) && params.name !== 'ui_operation')) throw expectedError('Unsupported selected-window tool');
        const args = params.arguments || {}; const definition = toolDefinitions(true).find(t => t.name === params.name);
        if (!definition) throw windowError('unsupported_action', 'Window Use is temporarily available only on Windows.', { actionExecuted: false });
        if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !Object.hasOwn(definition.inputSchema.properties, k)) || definition.inputSchema.required.some(k => !Object.hasOwn(args, k))) throw expectedError('Invalid tool arguments');
        if (definition.inputSchema.required.includes('windowId') && (typeof args.windowId !== 'string' || !args.windowId.length)) throw expectedError('Invalid window ID');
        if (params.name === 'ui_operation' && (typeof args.requestToken !== 'string' || !/^[a-fA-F0-9]{64}$/.test(args.requestToken))) throw expectedError('Invalid prepared UI request token');
        const threadId = parseThreadMetadata(params._meta);
        const trustedMeta = relayMetadata(params._meta);
        result = callResult(await relay(threadId, params.name, args, trustedMeta));
      } catch (e) { result = { content: [{ type: 'text', text: JSON.stringify(errorPayload(e)) }], isError: true }; }
    } else return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
    return { jsonrpc: '2.0', id, result };
  };
}
async function runProtocol({ input = process.stdin, output = process.stdout, protocol = createProtocol() } = {}) {
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    let response;
    try { response = await protocol(JSON.parse(line)); } catch { response = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
    if (response) output.write(JSON.stringify(response) + '\n');
  }
}
module.exports = { parseThreadMetadata, relayMetadata, toolDefinitions, pipeRequest, createRelay, callResult, createProtocol, runProtocol };
if (require.main === module) runProtocol().catch(() => { process.exitCode = 1; });
