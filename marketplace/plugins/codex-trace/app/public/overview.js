(() => {
  'use strict';
  const lanes = {input: '输入', model: '模型', tool: '工具'};
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const length = ([a, b]) => b - a;
  const pad = n => String(n).padStart(2, '0');
  function clock(ms, precision = 'ms') {
    const d = new Date(Math.round(ms));
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (precision === 'day') return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + hm;
    const hms = hm + ':' + pad(d.getSeconds());
    return precision === 'ms' ? hms + '.' + String(d.getMilliseconds()).padStart(3, '0') : hms;
  }
  function svg(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  }
  function html(tag, cls, text = '') {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  }

  window.createOverview = (host, {select, range}) => {
    const root = html('div', 'ov');
    const bar = html('div', 'ov-bar');
    for (const [lane, label] of Object.entries(lanes)) bar.append(html('span', 'ov-key ov-' + lane, label));
    const status = html('span', 'ov-status');
    const reset = html('button', 'ov-reset', '重置');
    reset.type = 'button';
    reset.title = '清除选区并还原缩放 (Esc)';
    const tip = html('div', 'ov-tip');
    tip.hidden = true;
    bar.append(status, reset, tip);
    const chart = svg('svg', {class: 'ov-chart', height: 76, width: '100%', tabindex: 0,
      role: 'group', 'aria-label': '时间概览。点击定位，拖动框选，滚轮缩放，右键拖动平移，右击清除选区。方向键定位，正负键缩放。'});
    root.append(bar, chart);
    host.replaceChildren(root);

    let events = [], selected = null, bounds = null, zoom = null, brush = null;
    let width, marks = [], drag, queued, timer, hovered;
    const padX = 6;
    const domain = () => zoom || bounds;
    const at = px => domain()[0] + length(domain()) * clamp((px-padX)/(width-2*padX), 0, 1);
    const x = ms => length(domain()) ? padX + (ms-domain()[0]) * (width-2*padX) / length(domain()) : width/2;
    const px = e => e.clientX - chart.getBoundingClientRect().left;

    // Keep viewport and brush in absolute time so appends don't move the selection.
    function viewport(left, span) {
      if (span >= length(bounds)) return null;
      const start = clamp(left, bounds[0], bounds[1]-span);
      return [start, start+span];
    }
    function scale(factor, anchor) {
      if (!bounds || !length(bounds) || drag) return;
      const span = clamp(length(domain()) * factor, Math.min(10, length(bounds)), length(bounds));
      zoom = viewport(anchor - (anchor-domain()[0]) * span / length(domain()), span);
      draw();
    }
    function clearHover() {
      clearTimeout(timer);
      hovered = null;
      tip.hidden = true;
      chart.classList.remove('ov-has-hit');
    }
    const overlay = svg('g', {class: 'ov-layer'});
    function highlight() {
      overlay.replaceChildren();
      if (!bounds) return;
      const interval = drag?.moved && !drag.pan ? drag.interval : brush;
      if (interval && interval[0] <= domain()[1] && interval[1] >= domain()[0]) {
        const a = Math.max(padX, x(interval[0])), b = Math.min(width-padX, x(interval[1]));
        overlay.append(svg('rect', {class:'ov-brush', x:a, y:1, width:Math.max(1,b-a), height:54, rx:2}));
      }
      for (const m of marks) {
        if (m.id !== selected && m !== hovered) continue;
        const className = m === hovered ? 'ov-hot' : 'ov-picked';
        overlay.append(svg('rect', {class:className, x:m.a-2, y:m.y-6, height:12,
          width:m.b-m.a+4, rx:m.point ? 6 : 4}));
      }
      if (interval) {
        const ms = length(interval);
        status.textContent = ms < 1000 ? ms+' ms' : +(ms/1000).toFixed(2)+' s';
      } else status.textContent = zoom ? +(length(bounds)/length(zoom)).toFixed(1)+'×' : '';
      reset.disabled = !zoom && !interval;
    }
    function draw() {
      clearHover();
      width = Math.max(1, chart.getBoundingClientRect().width);
      const children = [];
      marks = [];
      reset.disabled = !zoom && !brush;
      status.textContent = '';
      if (!bounds || width <= 2*padX) {
        chart.replaceChildren();
        root.hidden = !bounds;
        return;
      }
      children.push(svg('rect', {class:'ov-floor', width, height:56, rx:6}));
      const span = length(domain());
      const precision = span >= 86400000 ? 'day' : span < 8000 ? 'ms' : 'sec';
      const divisions = Math.min(Math.ceil(span),clamp(Math.floor(width / (precision === 'sec' ? 69 : 94))-1, 1, 6));
      for (let i = 0; i <= divisions; ++i) {
        const pos = divisions ? padX + (width-2*padX)*i/divisions : width/2;
        const label = svg('text', {x:!divisions ? pos : i === 0 ? 0 : i === divisions ? width : pos, y:70,
          'text-anchor':!divisions ? 'middle' : i === 0 ? 'start' : i === divisions ? 'end' : 'middle'});
        label.textContent = clock(at(pos), precision);
        children.push(svg('path', {class:'ov-tick', d:'M'+pos+' 3v51'}), label);
      }
      // Pack coincident marks into a handful of SVG paths; keep individual hit targets.
      const rows = {input:10, model:28, tool:46};
      const paths = {input:new Set(), model:new Set(), tool:new Set()};
      for (const y of Object.values(rows)) children.push(svg('path', {class:'ov-track', d:'M6 '+y+'H'+(width-6)}));
      for (const e of events) {
        const end = Number.isFinite(e.end) && e.end > e.start ? e.end : e.start;
        if (end < domain()[0] || e.start > domain()[1]) continue;
        const a = Math.round(Math.max(padX,x(e.start))*2)/2;
        const b = Math.round(Math.min(width-padX,x(end))*2)/2;
        const point = end === e.start;
        const y = rows[e.lane];
        paths[e.lane].add(point
          ? 'M'+a+' '+(y-3)+'a3 3 0 1 1 0 6a3 3 0 1 1 0 -6z'
          : 'M'+a+' '+(y-3.5)+'h'+Math.max(1,b-a)+'v7H'+a+'z');
        marks.push({id:e.id, event:e, y, point, a:point ? a-3 : a, b:point ? a+3 : Math.max(a+1,b)});
      }
      for (const [lane, path] of Object.entries(paths)) {
        children.push(svg('path', {class:'ov-mark ov-'+lane, d:[...path].join('')}));
      }
      chart.replaceChildren(...children, overlay);
      highlight();
    }
    function hit(e) {
      const p = px(e), q = e.clientY - chart.getBoundingClientRect().top;
      let nearest = null, best = Infinity;
      for (const m of marks) {
        if (Math.abs(m.y-q)>9) continue;
        const dist = Math.max(0,m.a-p,p-m.b);
        if (dist > 4) continue;
        const score = dist + Math.abs((m.a+m.b)/2-p)*0.001;
        if (score < best) { nearest = m; best = score; }
      }
      return nearest;
    }
    function hover(mark, delay = 500) {
      if (hovered === mark) return;
      clearHover();
      hovered = mark;
      chart.classList.toggle('ov-has-hit', !!mark);
      highlight();
      if (!mark) return;
      const e = mark.event;
      timer = setTimeout(() => {
        const duration = Number.isFinite(e.end) && e.end >= e.start ? ' · '+(e.end-e.start)+' ms' : '';
        tip.replaceChildren(html('span','ov-key ov-'+e.lane,e.label), html('span','',clock(e.start)+duration));
        tip.hidden = false;
      }, delay);
    }
    function choose(mark) {
      if (brush && (!mark || mark.event.start > brush[1] || (mark.event.end ?? mark.event.start) < brush[0])) {
        brush = null;
        range(null);
      }
      if (mark) {
        selected = mark.id;
        select(mark.id);
      }
      highlight();
    }
    function restore() {
      const hadBrush = !!brush;
      brush = zoom = null;
      draw();
      if (hadBrush) range(null);
    }
    reset.addEventListener('click', restore);
    chart.addEventListener('wheel', e => {
      if (!bounds || drag || !e.deltaY) return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
      scale(Math.exp(clamp(delta,-200,200)*0.004),at(px(e)));
    }, {passive:false});
    chart.addEventListener('contextmenu', e => e.preventDefault());
    chart.addEventListener('pointerleave', () => hover(null));
    chart.addEventListener('pointerdown', e => {
      if (!bounds || drag || (e.button !== 0 && e.button !== 2)) return;
      chart.setPointerCapture(e.pointerId);
      clearHover();
      drag = {id:e.pointerId, pan:e.button === 2, start:px(e), view:domain(), moved:false};
    });
    function move(e) {
      if (!drag) { hover(hit(e)); return; }
      if (e.pointerId !== drag.id) return;
      const dx = px(e)-drag.start;
      if (!drag.moved && Math.abs(dx)<4) return;
      drag.moved = true;
      if (drag.pan) {
        zoom = viewport(drag.view[0] - dx*length(drag.view)/(width-2*padX),length(drag.view));
        draw();
      } else {
        drag.interval = [Math.round(at(drag.start)),Math.round(at(px(e)))].sort((a,b) => a-b);
        highlight();
      }
    }
    chart.addEventListener('pointermove', move);
    function finish(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const commit = e.type === 'pointerup';
      if (commit) move(e);
      const previous = drag;
      drag = null;
      if (queued) update(...queued);
      if (!commit) { highlight(); return; }
      if (previous.interval) {
        brush = previous.interval;
        highlight();
        range([...brush]);
      } else if (!previous.moved) choose(previous.pan ? null : hit(e));
    }
    chart.addEventListener('pointerup', finish);
    chart.addEventListener('pointercancel', finish);
    chart.addEventListener('lostpointercapture', finish);
    chart.addEventListener('keydown', e => {
      if (!bounds || drag) return;
      if (e.key === 'Escape') restore();
      else if (['+', '=', '-'].includes(e.key)) scale(e.key === '-' ? 2 : .5, at(width/2));
      else if (marks.length && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const i = marks.findIndex(m => m.id === selected);
        const m = marks[clamp(i+(e.key === 'ArrowLeft' ? -1 : 1),0,marks.length-1)];
        choose(m);
        hover(m,0);
      } else return;
      e.preventDefault();
    });

    function update(items, id) {
      if (drag) { queued = [items,id]; return; }
      queued = null;
      selected = id;
      events = items.filter(e => Number.isFinite(e.start) && Object.hasOwn(lanes,e.lane));
      let start = Infinity, end = -Infinity;
      for (const e of events) {
        start = Math.min(start,e.start);
        end = Math.max(end,e.start,Number.isFinite(e.end) ? e.end : e.start);
      }
      bounds = events.length ? [start,end] : null;
      if (bounds && zoom) zoom = viewport(zoom[0],length(zoom));
      root.hidden = !bounds;
      draw();
    }
    if (window.ResizeObserver) new window.ResizeObserver(draw).observe(root);
    root.hidden = true;
    return {update, reset() {
      queued = drag = brush = zoom = null;
      update([],null);
    }};
  };
})();
