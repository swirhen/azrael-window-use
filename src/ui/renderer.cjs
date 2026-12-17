'use strict';
// Settings-row/card structure and approval language adapted from Azrael's
// scripts/inject-window-control.cjs and scripts/window-control-host.cjs.
(() => {
  const bridge = window.windowUse;
  const main = document.getElementById('main');
  const status = document.getElementById('save-status');
  let state, pending = false, error = '', disposed = false, expiryTimer, unsubscribe;
  let revision = 0;
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (label, handler, className = '') => {
    const element = node('button', className, label);
    element.type = 'button'; element.disabled = pending;
    element.addEventListener('click', handler);
    return element;
  };
  function accept(snapshot) {
    if (disposed || !snapshot?.settings) return;
    state = snapshot; revision++;
    render();
  }
  async function command(action, payload = {}) {
    if (pending || disposed) return;
    pending = true; error = ''; render();
    try {
      const result = await bridge.command(action, payload);
      if (disposed) return;
      if (result?.settings) accept(result);
      else accept(await bridge.snapshot());
    } catch (cause) { error = cause?.message || String(cause); }
    finally { pending = false; if (!disposed) render(); }
  }
  async function load() {
    error = ''; render();
    const startRevision = revision;
    try { const snapshot = await bridge.snapshot(); if (revision === startRevision) accept(snapshot); }
    catch (cause) { error = cause?.message || String(cause); render(); }
  }
  // Line icons drawn with currentColor so they follow the theme tokens.
  const ICONS = { chevron: 'M4 6l4 4 4-4', check: 'M3.5 8.5l3 3 6-7', minus: 'M4 8h8', plus: 'M8 4v8M4 8h8' };
  function icon(name, className = 'icon') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('class', className); svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', ICONS[name]); svg.append(path);
    return svg;
  }
  function row(label, description, control) {
    const element = node('div', 'row');
    const text = node('div', 'row-text');
    text.append(node('div', 'label', label));
    if (description) text.append(node('div', 'description', description));
    element.append(text); if (control) element.append(control);
    return element;
  }
  function select(options, selected, handler, label) {
    const picker = node('div', 'mode-picker');
    const trigger = button('', () => menu.hidden ? open() : close());
    trigger.setAttribute('aria-label', label); trigger.setAttribute('aria-haspopup','listbox');
    trigger.setAttribute('aria-expanded','false'); trigger.setAttribute('aria-controls', `picker-${label}`);
    trigger.append(node('span','', options.find(([value])=>value===selected)?.[1] || selected), icon('chevron','chevron'));
    const menu = node('div','mode-options'); menu.id = `picker-${label}`; menu.hidden = true;
    menu.setAttribute('role','listbox'); menu.setAttribute('aria-label',label);
    const entries = options.map(([value,text], index) => {
      const option = button('', () => { close(); handler(value); });
      option.append(node('span','',text),icon('check','check'));
      option.setAttribute('role','option'); option.setAttribute('aria-selected',String(value===selected)); option.tabIndex=-1;
      option.addEventListener('keydown',event=>{
        if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
          event.preventDefault(); entries[event.key==='Home'?0:event.key==='End'?entries.length-1:(index+(event.key==='ArrowDown'?1:entries.length-1))%entries.length].focus();
        } else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);}
      });
      menu.append(option); return option;
    });
    function close(focus=false){menu.hidden=true;trigger.setAttribute('aria-expanded','false');if(focus)trigger.focus();}
    function open(index){menu.hidden=false;trigger.setAttribute('aria-expanded','true');entries[index ?? Math.max(0,options.findIndex(([value])=>value===selected))].focus();}
    trigger.addEventListener('keydown',event=>{if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();open(event.key==='Home'?0:event.key==='End'?entries.length-1:undefined);}});
    picker.addEventListener('focusout',event=>{if(!picker.contains(event.relatedTarget))close();});
    picker.append(trigger,menu);return picker;
  }
  // Screen grid for place_window: steppers for columns/rows and a preview of
  // the screen with agent cells and the user's right-most column.
  function stepper(label, unit, value, min, max, change) {
    const group = node('div', 'stepper'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', label);
    const less = button('', () => change(value - 1), 'step'); less.append(icon('minus')); less.disabled = pending || value <= min;
    less.setAttribute('aria-label', label + 'を減らす'); less.title = label + 'を減らす';
    const more = button('', () => change(value + 1), 'step'); more.append(icon('plus')); more.disabled = pending || value >= max;
    more.setAttribute('aria-label', label + 'を増やす'); more.title = label + 'を増やす';
    const shown = node('span', 'step-value', value + unit); shown.setAttribute('aria-live', 'polite');
    group.append(node('span', 'step-label', label), less, shown, more);
    return group;
  }
  function layoutGrid(grid) {
    const save = next => command('setLayoutGrid', next);
    const count = grid.columns * grid.rows;
    const userCells = new Set(Array.isArray(grid.userCells) ? grid.userCells : Array.from({ length: grid.rows }, (_, line) => line * grid.columns + grid.columns));
    const isDefault = grid.columns === 3 && grid.rows === 2 && userCells.size === 2 && userCells.has(3) && userCells.has(6) && grid.autoPlace !== false;
    const block = node('div', 'grid-setting');
    const head = row('作業領域グリッド', '', null);
    const controls = node('div', 'grid-steppers');
    controls.append(stepper('横', '列', grid.columns, 2, 6, columns => save({ columns, rows: grid.rows })), stepper('縦', '行', grid.rows, 1, 4, rows => save({ columns: grid.columns, rows })));
    head.append(controls);
    const preview = node('div', 'grid-preview');
    preview.setAttribute('role', 'group');
    preview.setAttribute('aria-label', `横 ${grid.columns}列、縦 ${grid.rows}行のグリッド。セルをクリックしてユーザー優先セルを指定します。`);
    preview.style.gridTemplateColumns = `repeat(${grid.columns}, 1fr)`;
    preview.style.gridTemplateRows = `repeat(${grid.rows}, 1fr)`;
    for (let line = 0; line < grid.rows; line++) for (let column = 0; column < grid.columns; column++) {
      const number = line * grid.columns + column + 1, user = userCells.has(number);
      // Toggling keeps at least one cell available to agents.
      const lastAgent = !user && count - userCells.size === 1;
      const cell = button('', () => { const next = new Set(userCells); if (user) next.delete(number); else next.add(number); command('setLayoutUserCells', { cells: [...next].sort((a, b) => a - b) }); }, user ? 'grid-cell user' : 'grid-cell');
      cell.disabled = pending || lastAgent;
      cell.setAttribute('aria-pressed', String(user));
      cell.setAttribute('aria-label', `${number}番セル、${user ? 'ユーザー優先' : '作業セル'}`);
      cell.title = lastAgent ? '作業セルが1つ以上必要です' : user ? 'クリックして作業セルに変更' : 'クリックしてユーザー優先に指定';
      cell.append(node('span', 'cell-number', String(number)));
      if (user) cell.append(node('span', 'cell-tag', 'ユーザー優先'));
      preview.append(cell);
    }
    const legend = node('div', 'grid-legend');
    const key = (className, text) => { const item = node('span', 'legend-item'); item.append(node('span', 'swatch ' + className), node('span', '', text)); return item; };
    legend.append(key('agent', '作業セル'), key('user', 'ユーザー優先'));
    if (!isDefault) legend.append(button('初期値に戻す', () => command('resetLayout'), 'text-button'));
    const body = node('div', 'grid-body'); body.append(preview, legend);
    block.append(head, body);
    return block;
  }
  function appIcon(identity, desktop = false) {
    const icon = node('div','app-icon'); icon.setAttribute('aria-hidden','true');
    const fallback = node('span','',desktop?'▧':'◇'); icon.append(fallback);
    const source = identity?.locked ? '../assets/app-icon-32.png' : identity?.icon;
    const hasImage = identity?.locked || typeof source === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(source);
    if(!identity?.locked&&(identity?.iconState==='loading'||hasImage)){
      icon.classList.add('icon-loading');fallback.textContent='';
      icon.setAttribute('aria-hidden','false');icon.setAttribute('role','img');icon.setAttribute('aria-label','アプリアイコンを読み込み中');
    }
    if (hasImage) {
      const image = node('img'); image.alt='';
      image.addEventListener('load',()=>{fallback.hidden=true;icon.classList.remove('icon-loading');icon.setAttribute('aria-hidden','true');});
      image.addEventListener('error',()=>{image.remove();fallback.hidden=false;fallback.textContent=desktop?'▧':'◇';icon.classList.remove('icon-loading');icon.setAttribute('aria-hidden','true');});
      image.src=source;icon.append(image);
    }
    return icon;
  }
  function appForm(protectedList) {
    const form=node('form','add-app-form'), id=protectedList?'protected-path':'allowed-path';
    const label=node('label','',protectedList?'ブロックする実行ファイルパス':'実行ファイルパス');label.htmlFor=id;
    const input=node('input');input.id=id;input.placeholder=protectedList?'C:\\Apps\\PrivateApp.exe':'C:\\Apps\\App.exe';input.disabled=pending;input.spellcheck=false;
    const controls=node('div');const add=button('追加',()=>{});add.type='submit';controls.append(input,add);form.append(label,controls);
    form.addEventListener('submit',event=>{event.preventDefault();if(input.value.trim())void command(protectedList?'addProtectedApp':'addAllowedApp',{executable:input.value.trim()});});return form;
  }
  function apps(title, description, items, protectedList) {
    const head = node('div', 'section-head'); head.append(node('h2', '', title));
    head.append(button('+ アプリを選択', () => command(protectedList?'addProtectedApp':'addAllowedApp'), 'text-button'));
    const card = node('section', 'card'); card.setAttribute('aria-label', title);
    for (const app of items) {
      const name = app.locked ? 'Azrael Window Use' : app.label || app.executable;
      const item = row(name, '', null); item.classList.add('app-row');
      item.firstChild.append(node('div', 'path', app.executable));
      item.prepend(appIcon(app));
      if (protectedList && app.locked) item.append(node('span', 'locked', '常に保護'));
      else {
        const remove = button('×', () => command(protectedList ? 'removeProtectedApp' : 'removeAllowedApp', { executable: app.executable }), 'remove');
        remove.setAttribute('aria-label', `${name} を削除`); remove.title = '削除'; item.append(remove);
      }
      card.append(item);
    }
    if (!items.length) card.append(node('p', 'empty', '登録されたアプリはありません。'));
    main.append(head);if(description)main.append(node('p','section-copy',description));main.append(card,appForm(protectedList));
  }
  function settings() {
    const settings = state.settings;
    const card = node('section', 'card');
    const toggle = button('', () => command('setEnabled', { enabled: !settings.enabled }), 'switch');
    toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', String(settings.enabled)); toggle.setAttribute('aria-label', 'Azrael Window Use を有効にする');
    card.append(row('Azrael Window Use を有効にする', 'モデルによるウィンドウの観察と制御を許可します。', toggle));
    card.append(row('権限モード', ({ observe: 'ウィンドウの観察と読み取りのみ許可します。', ask: 'アプリを制御する前に承認を求めます。', full: 'アプリごとの追加承認なしで制御を許可します。' })[settings.mode], select([['observe', '観察のみ'], ['ask', '承認を求める'], ['full', 'すべて許可']], settings.mode, mode => command('setMode', { mode }), '権限モード')));
    const stopOnError = settings.layoutGrid?.stopOnError !== false;
    const stopOnErrorToggle = button('', () => command('setStopOnError', { enabled: !stopOnError }), 'switch');
    stopOnErrorToggle.setAttribute('role', 'switch'); stopOnErrorToggle.setAttribute('aria-checked', String(stopOnError)); stopOnErrorToggle.setAttribute('aria-label', '異常終了時に自動停止する');
    card.append(row('異常終了時に自動停止する', '予期しないエラーで終了したとき、安全のため停止状態にします。', stopOnErrorToggle));
    main.append(card);
    apps('ホワイトリストアプリ', '承認を求めるモードで追加承認なしに制御できるアプリです。保護されたアプリは常にブロックされます。', settings.allowedApps || [], false);
    apps('保護されたアプリ', '観察と制御を常にブロックします。', settings.protectedApps || [], true);
    const appearance = node('section', 'card'); appearance.append(row('テーマ', '', select([['system', 'システム'], ['light', 'ライト'], ['dark', 'ダーク']], state.theme, theme => command('setTheme', { theme }), 'テーマ')));
    const autoPlace = settings.layoutGrid?.autoPlace !== false;
    const autoPlaceToggle = button('', () => command('setLayoutAutoPlace', { enabled: !autoPlace }), 'switch');
    autoPlaceToggle.setAttribute('role', 'switch'); autoPlaceToggle.setAttribute('aria-checked', String(autoPlace)); autoPlaceToggle.setAttribute('aria-label', 'ウィンドウを自動配置する');
    appearance.append(row('ウィンドウを自動配置する', '操作開始時にウィンドウを作業セルへ自動で移動・サイズ調整します。', autoPlaceToggle));
    appearance.append(layoutGrid(settings.layoutGrid || { columns: 3, rows: 2 }));
    main.append(node('h2', '', '画面'), appearance);
    const connection = state.connection || {};
    const connectionCard = node('div', 'status-card');
    const text = node('div', 'row-text'); const title = node('div', 'status-title');
    title.append(node('span', `dot${connection.connected && !connection.stopped ? ' connected' : ''}`), node('span', '', connection.stopped ? '制御が停止しています' : connection.connected ? '接続済み' : '接続待機中'));
    text.append(title, node('div', 'connection', connection.clientName || 'MCP クライアントを接続して開始してください。'));
    const stop = button(connection.stopped ? '再開' : '停止', () => command(connection.stopped ? 'resume' : 'stop'), 'small');
    stop.disabled = pending;
    connectionCard.append(text, stop); main.append(connectionCard);
  }
  function approval() {
    const approvals = state.approvals || [];
    const request = approvals.find(item => item.expiresAt > Date.now());
    if (!request) {
      const empty = node('div', 'approval-empty');
      empty.append(node('div', 'brand-mark', '✓'), node('h1', '', '待機中のリクエストはありません'), node('p', '', 'リクエストは処理されたか、期限切れになりました。'), button('設定を開く', () => command('openSettings')));
      main.append(empty); return;
    }
    const desktop = request.permission === 'desktop';
    const observation = request.permission === 'observation';
    main.append(node('h1', '', desktop ? 'デスクトップへのアクセスを許可しますか？' : observation ? 'アプリの観察を許可しますか？' : 'アプリの制御を一時的に許可しますか？'));
    main.append(node('p', 'approval-copy', desktop ? '画面全体を読み取り、複数のアプリをマウスやキーボードで操作できます。' : observation ? 'このアプリのウィンドウをキャプチャし、画面に表示された内容を読み取ることができます。' : 'このアプリの画面を読み取り、マウスやキーボードで操作できます。'));
    const app = node('div', 'approval-app');
    const target=node('div','row-text');target.append(node('div', 'label', desktop ? 'デスクトップ全体' : request.app?.name || 'アプリ'), node('div', 'path', desktop ? 'すべてのモニター · 画面に表示された複数アプリ' : request.app?.executable || '実行ファイル情報なし'));
    app.append(appIcon(desktop?null:request.app, desktop),target); main.append(app);
    main.append(node('p', 'approval-note', 'この接続が終了すると許可も終了します。'));
    const actions = node('div', 'approval-actions');
    const respond = decision => command('respondApproval', { id: request.id, decision });
    actions.append(button('拒否', () => respond('deny')), button('この接続で許可', () => respond('session'), 'primary')); main.append(actions);
    if (!desktop && !observation) main.append(button('このアプリを常に許可', () => respond('always'), 'always-button'));
    document.getElementById('version').textContent = `期限 ${new Date(request.expiresAt).toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit',second:'2-digit'})}`;
    expiryTimer = setTimeout(render, Math.min(Math.max(1, request.expiresAt - Date.now() + 10), 2147483647));
  }
  function render() {
    if (disposed) return;
    clearTimeout(expiryTimer);
    const focused = document.activeElement;
    const focusLabel = main.contains(focused) ? focused.getAttribute('aria-label') || focused.textContent : null;
    const focusId = main.contains(focused) ? focused.id : null;
    const drafts = [...main.querySelectorAll('input[id]')].map(input=>[input.id,input.value]);
    main.replaceChildren(); main.setAttribute('aria-busy', String(pending || !state));
    document.documentElement.dataset.theme = state?.theme || 'system';
    status.textContent = pending ? '保存中…' : '';
    const settingsView = state?.view === 'settings';
    document.body.dataset.view = state?.view || '';
    document.getElementById('brand-name').textContent = settingsView ? 'Azrael Window Use 設定' : 'Azrael Window Use';
    const footerLeft=document.getElementById('footer-left'),footerRight=document.getElementById('footer-right');
    footerLeft.replaceChildren();footerRight.replaceChildren();
    if(settingsView){footerLeft.append(button('設定を初期化',()=>command('resetSettings'),'reset-button'));footerRight.append(button('完了',()=>command('close'),'primary'));}
    else {const gear=button('',()=>command('openSettings'),'settings-button');gear.setAttribute('aria-label','設定を開く');gear.title='設定';const glyph=document.getElementById('settings-icon').content.firstElementChild.cloneNode(true);gear.append(glyph);footerLeft.append(gear);}
    const version=node('span');version.id='version';footerRight.append(version);
    if (error || state?.error) {
      const alert = node('div', 'error', error || state.error); alert.setAttribute('role', 'alert');
      alert.append(node('br'), button('再読み込み', load, 'small')); main.append(alert);
    }
    if (!state) main.append(node('p', 'loading', error ? '設定を読み込めませんでした。' : '設定を読み込み中…'));
    else if (state.view === 'approval') approval();
    else settings();
    for(const [id,value] of drafts){const input=document.getElementById(id);if(input)input.value=value;}
    if(focusId)document.getElementById(focusId)?.focus({preventScroll:true});
    else if (focusLabel) Array.from(main.querySelectorAll('button,select,input')).find(element => (element.getAttribute('aria-label') || element.textContent) === focusLabel)?.focus({ preventScroll: true });
  }
  for (const action of ['minimize', 'close']) document.getElementById(action).addEventListener('click', () => {
    Promise.resolve(bridge?.command(action)).catch(cause => { error = cause?.message || String(cause); render(); });
  });
  window.addEventListener('pagehide', () => { disposed = true; clearTimeout(expiryTimer); unsubscribe?.(); }, { once: true });
  document.addEventListener('click',event=>{for(const picker of main.querySelectorAll('.mode-picker'))if(!picker.contains(event.target)){picker.querySelector('.mode-options').hidden=true;picker.querySelector('button').setAttribute('aria-expanded','false');}});
  if (!bridge) { error = 'ローカル権限管理への接続を利用できません。'; render(); return; }
  unsubscribe = bridge.subscribe(accept);
  void load();
})();
