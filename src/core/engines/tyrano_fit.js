/* NTO Tradutor: a tradução costuma ser mais comprida que o original. Quando o texto não cabe
   na caixa de mensagem, no botão ou no espaço da tela, a letra diminui até caber. */
(function () {
  var MIN = 0.45;
  var px = function (v) { return parseFloat(v) || 0; };
  var kag = function () { return window.TYRANO && window.TYRANO.kag; };
  function area() {
    var b = document.getElementById('tyrano_base'), c = (kag() || {}).config || {};
    return { w: px(c.scWidth) || (b && b.offsetWidth) || 1280, h: px(c.scHeight) || (b && b.offsetHeight) || 720 };
  }
  // Guarda o tamanho que o jogo definiu; se o jogo mudar depois, vale o novo.
  function scale(el, prop, k) {
    var saved = el._nto || (el._nto = {}), s = saved[prop], now = el.style[prop];
    if (!s || now !== s.set) s = saved[prop] = { orig: now, set: now };
    if (!/px$/.test(s.orig)) return;
    el.style[prop] = k === 1 ? s.orig : Math.floor(px(s.orig) * k * 10) / 10 + 'px';
    s.set = el.style[prop];
  }
  function fitMessage(inner, H) {
    if (!inner.offsetParent || !inner.textContent) return;
    var styled = [inner].concat([].slice.call(inner.querySelectorAll('p, p span[style*="font-size"], p span[style*="line-height"]')));
    var top = px(getComputedStyle(inner).paddingTop);
    var limit = Math.min(inner.clientHeight, H - inner.offsetTop) - top;
    if (limit < 20) return;
    var ps = [].slice.call(inner.children), centered = getComputedStyle(inner).textAlign === 'center';
    for (var k = 1; k >= MIN; k -= 0.05) {
      // texto centralizado e reduzido não encosta nas bordas da tela
      if (centered) ps.forEach(function (p) { p.style.padding = k < 1 ? '0 6%' : ''; });
      for (var i = 0; i < styled.length; i++) { scale(styled[i], 'fontSize', k); scale(styled[i], 'lineHeight', k); }
      var bottom = 0;
      for (var j = 0; j < inner.children.length; j++) bottom = Math.max(bottom, inner.children[j].offsetTop + inner.children[j].offsetHeight);
      if (bottom - top <= limit + 1) return;
    }
  }
  function fitRow(els, W) {
    els.forEach(function (el) { scale(el, 'fontSize', 1); if (el._ntoW !== undefined) { el.style.width = el._ntoW; el._ntoW = undefined; } });
    els.forEach(function (el) {
      var button = el.tagName === 'DIV';
      // só onde o jogo reservou um espaço fixo: botão com altura definida ou texto solto sem largura
      if (button ? !el.style.height : px(el.style.width)) return;
      // entre botões o vão é maior, senão duas escolhas parecem uma frase só
      var left = el.offsetLeft, limit = W, gap = button ? Math.max(12, px(el.style.fontSize) * 0.8) : 8;
      els.forEach(function (o) {
        var same = Math.min(el.offsetTop + el.offsetHeight, o.offsetTop + o.offsetHeight) - Math.max(el.offsetTop, o.offsetTop);
        if (o !== el && o.offsetLeft > left + 20 && same > o.offsetHeight / 2) limit = Math.min(limit, o.offsetLeft - gap);
      });
      el.style.whiteSpace = 'nowrap';
      var need = el.scrollWidth, room = limit - left;
      if (button && need <= el.clientWidth) return;
      if (room > 20 && need > room) scale(el, 'fontSize', Math.max(MIN, room / need));
      if (button) { el._ntoW = el.style.width; el.style.width = Math.min(need, Math.max(room, 20)) + 'px'; }
    });
  }
  function fit() {
    var k = kag();
    if (!k || !k.stat || !k.config) return;
    var a = area();
    var bubble = (k.stat.fuki && k.stat.fuki.active) || (k.stat.vchat && k.stat.vchat.is_active) || String(k.stat.vertical) === 'true';
    if (!bubble) [].forEach.call(document.querySelectorAll('.message_inner'), function (m) { fitMessage(m, a.h); });
    fitRow([].filter.call(document.querySelectorAll('.layer > p, .layer_free > p, .layer_free > .glink_button, .layer_free > .button_graphic'), function (e) {
      return e.offsetParent && e.textContent.trim() && !e.classList.contains('vertical_text') && !e.classList.contains('glink_button_auto_place') && getComputedStyle(e).position === 'absolute';
    }), a.w);
  }
  function start() {
    // childList: só reage a texto novo na tela, não à animação das letras
    new MutationObserver(function () { try { fit(); } catch (e) { /* nunca atrapalha o jogo */ } })
      .observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
