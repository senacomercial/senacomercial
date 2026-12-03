(function () {
  var CONTENT = '/pages/retomada14/app/content/';
  var FILES = ['comum', 'biblioteca', 'retomada-14', 'baixo-impacto', 'arrancada-5', 'turbo-28', 'turbo-21'];
  var data = {};
  var state = {
    preview: true,
    onboarded: false,
    profile: { degrau: 1, semPulo: false, planoB: false, saude: false },
    active: 'retomada-14',
    progress: {},
    products: ['retomada-14', 'baixo-impacto', 'arrancada-5', 'turbo-28', 'turbo-21'],
    session: ''
  };
  var view = 'acesso';
  var obStep = 0;
  var timer = null;
  var wakeLock = null;
  var libraryFilter = '';
  var onlyNoJump = false;
  var openExercise = '';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function $(id) { return document.getElementById(id); }
  function app() { return $('app'); }

  function idb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open('r14app', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function idbPut(value) {
    idb().then(function (db) {
      var tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, 'state');
    }).catch(function () {});
  }
  function loadState() {
    return idb().then(function (db) {
      return new Promise(function (resolve) {
        var req = db.transaction('kv', 'readonly').objectStore('kv').get('state');
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { resolve(null); };
      });
    }).catch(function () { return null; }).then(function (saved) {
      if (!saved) {
        try { saved = JSON.parse(localStorage.getItem('r14_app_state') || 'null'); } catch (e) { saved = null; }
      }
      if (saved && typeof saved === 'object') {
        state.onboarded = !!saved.onboarded;
        state.profile = Object.assign(state.profile, saved.profile || {});
        state.active = saved.active || state.active;
        state.progress = saved.progress || {};
        state.session = saved.session || '';
      }
    });
  }
  function saveState() {
    var snap = {
      onboarded: state.onboarded,
      profile: state.profile,
      active: state.active,
      progress: state.progress,
      session: state.session
    };
    try { localStorage.setItem('r14_app_state', JSON.stringify(snap)); } catch (e) {}
    idbPut(snap);
  }

  function quizSaved() {
    try { return JSON.parse(localStorage.getItem('r14_quiz') || 'null'); } catch (e) { return null; }
  }
  function applyQuiz(q) {
    if (!q) return false;
    state.profile.degrau = q.nivel === 'semconst' ? 2 : 1;
    state.profile.semPulo = (q.artic && q.artic !== 'nenhum') || q.local === 'ape';
    state.profile.planoB = q.tempo === '5' || q.tempo === 'varia';
    state.profile.saude = q.artic === 'saude';
    return !!(q.nivel || q.artic || q.local);
  }

  function product(id) { return data[id]; }
  function exercise(id) {
    var all = data.biblioteca && data.biblioteca.exercicios;
    return (all && all[id]) || { id: id, nome: id, execucao: [], cuidado: '', mais_facil: '', mais_dificil: '', unilateral: false, sem_pulo: false, grupo: '' };
  }
  var FIGURAS = {"sentar_levantar":"sentar_levantar.webp","flexao_parede":"flexao_parede.webp","prancha_joelhos":"prancha_joelhos.webp","marcha_lugar":"marcha_lugar.webp","circulos_ombro":"circulos_ombro.webp","circulos_quadril":"circulos_quadril.webp","along_posterior":"along_posterior.webp","along_costas":"along_costas.webp","along_peito":"along_peito.webp","along_quadriceps":"along_quadriceps.webp","respiracao":"respiracao.webp","ponte_gluteo":"ponte_gluteo.webp","agachamento_livre":"agachamento_livre.webp","flexao_joelhos":"flexao_joelhos.webp","avanco_estatico":"avanco_estatico.webp","agachamento_pausa":"agachamento_pausa.webp","step_jack":"step_jack.webp","flexao_inclinada_baixa":"flexao_inclinada_baixa.webp","afundo_alternado":"afundo_alternado.webp","prancha":"prancha.webp","sentar_levantar_apoio":"sentar_levantar_apoio.webp","prancha_parede":"prancha_parede.webp","mini_agachamento_apoio":"mini_agachamento_apoio.webp","flexao_inclinada_alta":"flexao_inclinada_alta.webp","avanco_curto_apoio":"avanco_curto_apoio.webp","sentar_levantar_lento":"sentar_levantar_lento.webp","toque_para_tras":"toque_para_tras.webp","perdigueiro":"perdigueiro.webp","marcha_bracos":"marcha_bracos.webp","panturrilha":"panturrilha.webp","agachamento_sumo":"agachamento_sumo.webp","flexao_descida_lenta":"flexao_descida_lenta.webp","bom_dia_mochila":"bom_dia_mochila.webp","desenvolvimento_mochila":"desenvolvimento_mochila.webp","ponte_unilateral":"ponte_unilateral.webp","prancha_toque_ombro":"prancha_toque_ombro.webp","prancha_lateral_joelho":"prancha_lateral_joelho.webp","inseto_morto":"inseto_morto.webp","superman":"superman.webp","escalador_lento":"escalador_lento.webp","agachamento_parede":"agachamento_parede.webp","remada_mochila":"remada_mochila.webp"};
  function figura(id) {
    var file = FIGURAS[id];
    if (!file) return '';
    var nome = exercise(id).nome || '';
    return '<figure class="fig"><img src="/pages/retomada14/exercicios/' + file + '" alt="' + esc(nome ? ('Ilustração de ' + nome) : 'Ilustração do exercício') + '" width="800" height="1072" loading="lazy" decoding="async"><figcaption>Imagem ilustrativa</figcaption></figure>';
  }
  function owned() { return true; }
  function dayRecord(pid) {
    if (!state.progress[pid]) state.progress[pid] = {};
    return state.progress[pid];
  }
  function nextDay(pid) {
    var plan = product(pid);
    var days = (plan && plan.dias) || [];
    var rec = dayRecord(pid);
    for (var i = 0; i < days.length; i++) {
      if (!rec[days[i].dia] || !rec[days[i].dia].done) return days[i];
    }
    return days[days.length - 1] || null;
  }
  function resolveDay(pid, dia) {
    var copy = JSON.parse(JSON.stringify(dia));
    if (state.profile.degrau === 2 && copy.variantes && copy.variantes.degrau2) {
      var variant = copy.variantes.degrau2;
      copy.blocos = variant.blocos || copy.blocos;
      copy.plano_b = variant.plano_b || copy.plano_b;
      copy.degrau = variant.degrau || copy.degrau;
      copy.minutos = variant.minutos || copy.minutos;
    }
    var swaps = {};
    if (state.profile.semPulo && product('retomada-14') && product('retomada-14').substituicoes_sem_pulo) {
      swaps = Object.assign(swaps, product('retomada-14').substituicoes_sem_pulo);
    }
    if (pid === 'retomada-14' && state.profile.semPulo && owned('baixo-impacto') && product('baixo-impacto').equivalencias) {
      swaps = Object.assign(swaps, product('baixo-impacto').equivalencias);
    }
    function mapId(id) { return swaps[id] || id; }
    (copy.blocos || []).forEach(function (block) {
      if (block.exercicios) block.exercicios = block.exercicios.map(mapId);
      if (block.itens) block.itens = block.itens.map(function (item) { return { ex: mapId(item.ex), seg: item.seg }; });
    });
    if (copy.plano_b && copy.plano_b.blocos) {
      copy.plano_b.blocos.forEach(function (block) {
        if (block.exercicios) block.exercicios = block.exercicios.map(mapId);
        if (block.itens) block.itens = block.itens.map(function (item) { return { ex: mapId(item.ex), seg: item.seg }; });
      });
    }
    return copy;
  }
  function stepsFrom(blocks) {
    var steps = [];
    (blocks || []).forEach(function (block) {
      if (block.tipo === 'circuito') {
        var rounds = block.rodadas || 1;
        for (var r = 1; r <= rounds; r++) {
          (block.exercicios || []).forEach(function (ex) {
            steps.push({ kind: 'work', ex: ex, sec: block.trabalho_seg || 40, round: r, rounds: rounds, block: block.titulo || 'Circuito' });
            steps.push({ kind: 'rest', ex: ex, sec: block.pausa_seg || 20, round: r, rounds: rounds, block: 'Pausa' });
          });
        }
      } else {
        (block.itens || []).forEach(function (item) {
          steps.push({ kind: 'work', ex: item.ex, sec: item.seg || 40, round: 0, rounds: 0, block: block.titulo || '' });
        });
      }
    });
    return steps;
  }

  var PLANOS = ['retomada-14', 'baixo-impacto', 'arrancada-5', 'turbo-28', 'turbo-21'];
  function banner() { return ''; }
  function setNav(name) {
    var nav = $('nav');
    nav.hidden = name === 'acesso' || name === 'onboarding' || name === 'treino' || name === 'checkin';
    Array.prototype.forEach.call(nav.querySelectorAll('button'), function (btn) {
      btn.classList.toggle('on', btn.getAttribute('data-go') === name);
    });
  }
  function show(name) {
    view = name;
    setNav(name);
    if (name === 'acesso') renderAcesso();
    else if (name === 'onboarding') renderOnboarding();
    else if (name === 'hoje') renderHoje();
    else if (name === 'treino') renderTreino();
    else if (name === 'checkin') renderCheckin();
    else if (name === 'progresso') renderProgresso();
    else if (name === 'biblioteca') renderBiblioteca();
    else if (name === 'planos') renderPlanos();
    else if (name === 'ajuda') renderAjuda();
  }

  function enterApp() {
    var quiz = quizSaved();
    var forced = PLANOS.indexOf(new URLSearchParams(location.search).get('plano') || '') !== -1;
    applyQuiz(quiz);
    if (!state.onboarded && (!forced || state.profile.saude)) {
      obStep = 0;
      show('onboarding');
      return;
    }
    if (!state.onboarded) {
      state.onboarded = true;
      saveState();
    }
    show('hoje');
  }

  function onboardingSteps() {
    var quiz = quizSaved();
    var steps = [];
    if (!(quiz && quiz.nivel)) {
      steps.push('rotina');
    } else {
      steps.push('degrau');
    }
    if (!(quiz && (quiz.artic || quiz.local))) steps.push('corpo');
    if (state.profile.saude) steps.push('saude');
    steps.push('aceite');
    return steps;
  }
  function renderOnboarding() {
    var steps = onboardingSteps();
    var current = steps[Math.min(obStep, steps.length - 1)];
    var html = banner() + '<p class="brand">Retomada<b> 14</b></p>';
    if (current === 'degrau') {
      html += '<h1>Seu ponto de partida: Degrau ' + state.profile.degrau + '</h1>' +
        '<p>' + esc(data.comum.metodo.ideia) + '</p>' +
        (state.profile.semPulo ? '<p>Seu plano troca o polichinelo com salto pela marcha no lugar.</p>' : '') +
        (state.profile.planoB ? '<p>Nos dias corridos, o Plano B de 5 minutos conta como dia feito.</p>' : '') +
        '<button class="cta" id="ob-next" type="button">Continuar</button>';
    } else if (current === 'rotina') {
      html += '<h1>Como está a sua rotina de treino?</h1>' +
        '<button class="opt" type="button" data-nivel="parado">Parada há mais de 6 meses</button>' +
        '<button class="opt" type="button" data-nivel="vezoutra">Treino de vez em quando</button>' +
        '<button class="opt" type="button" data-nivel="semconst">Treino, mas sem constância</button>';
    } else if (current === 'corpo') {
      html += '<h1>Quer a versão sem pulo?</h1><p>Para quem prefere poupar joelhos ou costas, ou treina em apartamento.</p>' +
        '<button class="opt" type="button" data-pulo="sim">Sim, sem pulo</button>' +
        '<button class="opt" type="button" data-pulo="nao">Não precisa</button>';
    } else if (current === 'saude') {
      html += '<h1>Antes de começar</h1><div class="warn">' + esc(data.comum.seguranca.aviso_medico) + '</div>' +
        '<button class="cta" id="ob-next" type="button">Entendi</button>';
    } else {
      html += '<h1>Aviso de segurança</h1><p>' + esc(data.comum.seguranca.aviso_medico) + '</p>' +
        '<p>' + esc(data.comum.seguranca.esforco) + '</p>' +
        '<label class="muted" for="lembrete">Horário do lembrete, se quiser</label>' +
        '<input class="field" id="lembrete" type="time" name="reminder">' +
        '<button class="cta" id="ob-ok" type="button">Entendi, vamos ao treino</button>';
    }
    app().innerHTML = html + legalFooter();
    Array.prototype.forEach.call(app().querySelectorAll('[data-nivel]'), function (btn) {
      btn.onclick = function () {
        state.profile.degrau = btn.getAttribute('data-nivel') === 'semconst' ? 2 : 1;
        obStep += 1;
        renderOnboarding();
      };
    });
    Array.prototype.forEach.call(app().querySelectorAll('[data-pulo]'), function (btn) {
      btn.onclick = function () {
        state.profile.semPulo = btn.getAttribute('data-pulo') === 'sim';
        obStep += 1;
        renderOnboarding();
      };
    });
    var next = $('ob-next');
    if (next) next.onclick = function () { obStep += 1; renderOnboarding(); };
    var ok = $('ob-ok');
    if (ok) ok.onclick = function () {
      var time = $('lembrete') && $('lembrete').value;
      if (time) state.profile.reminder = time;
      state.onboarded = true;
      saveState();
      if (time && window.Notification && Notification.permission === 'default') {
        Notification.requestPermission().catch(function () {});
      }
      show('hoje');
    };
  }

  function renderHoje() {
    var pid = state.active;
    var dia = nextDay(pid);
    if (!dia) {
      app().innerHTML = banner() + '<h1>Plano sem dias</h1>' + legalFooter();
      return;
    }
    var resolved = resolveDay(pid, dia);
    var circuito = (resolved.blocos || []).filter(function (b) { return b.tipo === 'circuito'; })[0];
    var ids = (circuito && circuito.exercicios) || [];
    app().innerHTML = banner() +
      '<p class="brand">Retomada<b> 14</b></p>' +
      planSelect(pid) +
      '<p class="tag">Dia ' + resolved.dia + '</p>' +
      '<h1>' + esc(resolved.titulo) + '</h1>' +
      '<p>' + esc(resolved.mensagem) + '</p>' +
      '<div class="card"><p><b>' + esc(resolved.minutos) + ' min</b></p>' +
      ids.map(function (id) {
        return '<article class="ex">' + figura(id) + '<p>' + esc(exercise(id).nome) + '</p></article>';
      }).join('') +
      '</div>' +
      (state.profile.planoB ? '<p class="muted">Plano B em destaque: 5 minutos também contam.</p>' : '') +
      '<button class="cta" id="comecar" type="button">Começar ' + esc(resolved.minutos) + ':00</button>' +
      '<button class="cta alt" id="plano-b" type="button">Dia corrido (5 min)</button>' +
      '<button class="ghost" id="ajuda" type="button">Segurança e ajuda</button>' +
      '<a class="ghost" href="/pages/retomada14/app/instalar">Instalar no celular</a>' +
      legalFooter();
    $('plano-select').onchange = function () { choosePlan($('plano-select').value); };
    $('comecar').onclick = function () { startTimer(pid, resolved, false); };
    $('plano-b').onclick = function () { startTimer(pid, resolved, true); };
    $('ajuda').onclick = function () { show('ajuda'); };
  }

  function startTimer(pid, dia, planoB) {
    var blocks = planoB && dia.plano_b ? dia.plano_b.blocos : dia.blocos;
    timer = {
      pid: pid,
      dia: dia.dia,
      planoB: !!planoB,
      steps: stepsFrom(blocks),
      index: 0,
      left: 0,
      running: true,
      easier: false,
      sheet: false,
      pain: false,
      beeped: false
    };
    if (!timer.steps.length) return;
    timer.left = timer.steps[0].sec;
    show('treino');
    resumeTimer();
  }
  function currentStep() { return timer && timer.steps[timer.index]; }
  function tick() {
    if (!timer || !timer.running) return;
    var now = Date.now();
    var left = Math.max(0, Math.ceil((timer.deadline - now) / 1000));
    if (left <= 3 && left > 0 && !timer.beeped) { timer.beeped = true; beep(); }
    if (left !== timer.left) {
      timer.left = left;
      paintTime();
    }
    if (now >= timer.deadline) advance();
  }
  function beep() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      var ctx = new Ctx();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.04;
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
    } catch (e) {}
  }
  function speak(text) {
    try {
      if (!state.profile.voz || !window.speechSynthesis) return;
      var utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'pt-BR';
      speechSynthesis.cancel();
      speechSynthesis.speak(utter);
    } catch (e) {}
  }
  function resumeTimer() {
    if (!timer) return;
    timer.running = true;
    timer.deadline = Date.now() + timer.left * 1000;
    timer.beeped = timer.left > 3 ? false : timer.beeped;
    clearInterval(timer.handle);
    timer.handle = setInterval(tick, 200);
    try {
      if (navigator.wakeLock && !wakeLock) navigator.wakeLock.request('screen').then(function (lock) { wakeLock = lock; }).catch(function () {});
    } catch (e) {}
    var step = currentStep();
    if (step && step.kind === 'work') speak('Agora: ' + exercise(step.ex).nome);
  }
  function pauseTimer() {
    if (!timer) return;
    timer.running = false;
    clearInterval(timer.handle);
    if (wakeLock) { wakeLock.release().catch(function () {}); wakeLock = null; }
  }
  function advance() {
    if (!timer) return;
    timer.index += 1;
    if (timer.index >= timer.steps.length) {
      pauseTimer();
      show('checkin');
      return;
    }
    timer.left = timer.steps[timer.index].sec;
    timer.beeped = false;
    renderTreino();
    resumeTimer();
  }
  function paintTime() {
    var el = $('tempo');
    if (!el || !timer) return;
    var m = Math.floor(timer.left / 60);
    var s = timer.left % 60;
    el.textContent = m + ':' + (s < 10 ? '0' : '') + s;
    var step = currentStep();
    var bar = $('barra');
    if (bar && step) bar.style.width = Math.max(0, 100 - (timer.left / step.sec) * 100) + '%';
    var side = $('lado');
    if (side && step && step.kind === 'work' && exercise(step.ex).unilateral) {
      side.hidden = timer.left > step.sec / 2;
    }
  }
  function renderTreino() {
    if (!timer) { show('hoje'); return; }
    var step = currentStep();
    if (!step) { show('checkin'); return; }
    var ex = exercise(step.ex);
    var next = timer.steps[timer.index + 1];
    var nextName = next ? exercise(next.ex).nome : 'fim do treino';
    app().innerHTML =
      '<p class="muted">' + esc(step.block) + (step.rounds ? ' · rodada ' + step.round + '/' + step.rounds : '') + '</p>' +
      (step.kind === 'work' ? '<div class="timer-fig">' + figura(step.ex) + '</div>' : '') +
      '<h1 id="ex-nome">' + esc(step.kind === 'rest' ? 'Pausa' : ex.nome) + '</h1>' +
      (step.kind === 'rest' ? '<p>Próximo: ' + esc(nextName) + '</p>' : '') +
      '<div class="timer" id="tempo" aria-live="polite">0:00</div>' +
      '<div class="bar"><i id="barra"></i></div>' +
      '<p id="lado" hidden>Troque de lado.</p>' +
      (timer.easier && ex.mais_facil ? '<div class="sheet">' + esc(ex.mais_facil) + '</div>' : '') +
      (timer.sheet ? '<div class="sheet"><p>' + (ex.execucao || []).map(esc).join('</p><p>') + '</p><p>' + esc(ex.cuidado) + '</p></div>' : '') +
      (timer.pain ? '<div class="warn" id="dor"><p>' + data.comum.seguranca.pare_agora.map(esc).join('</p><p>') + '</p><p><b>' + esc(data.comum.seguranca.pare_agora_acao) + '</b></p></div>' : '') +
      '<button class="cta" id="pausar" type="button">' + (timer.running ? 'Pausar' : 'Continuar') + '</button>' +
      '<button class="cta alt" id="pular" type="button">Pular</button>' +
      '<button class="ghost" id="como" type="button">Ver como faz</button>' +
      '<button class="ghost" id="facil" type="button">Versão mais fácil</button>' +
      '<button class="ghost" id="dor-btn" type="button">Senti dor / mal-estar</button>';
    paintTime();
    $('pausar').onclick = function () {
      if (timer.running) { pauseTimer(); renderTreino(); }
      else { resumeTimer(); renderTreino(); }
    };
    $('pular').onclick = function () { pauseTimer(); advance(); };
    $('como').onclick = function () { timer.sheet = !timer.sheet; renderTreino(); if (timer.running) resumeTimer(); };
    $('facil').onclick = function () { timer.easier = !timer.easier; renderTreino(); if (timer.running) resumeTimer(); };
    $('dor-btn').onclick = function () {
      pauseTimer();
      timer.pain = true;
      timer.running = false;
      renderTreino();
    };
  }

  function renderCheckin() {
    var pid = timer ? timer.pid : state.active;
    var raw = (product(pid).dias || []).filter(function (d) { return d.dia === (timer ? timer.dia : 0); })[0] || nextDay(pid);
    var dia = resolveDay(pid, raw);
    var checks = (dia.checklist || []).map(function (item, i) {
      return '<label class="check"><input type="checkbox" data-check="' + i + '"> ' + esc(item) + '</label>';
    }).join('');
    var notes = (dia.checkin || []).map(function (q, i) {
      return '<label class="muted">' + esc(q) + '</label><textarea class="field" data-note="' + i + '" maxlength="160"></textarea>';
    }).join('');
    app().innerHTML = banner() + '<h1>Check-in do dia ' + dia.dia + '</h1>' +
      '<div class="card">' + checks + '</div>' +
      '<p>Como foi hoje?</p>' +
      '<button class="opt" type="button" data-effort="leve">Leve</button>' +
      '<button class="opt" type="button" data-effort="noponto">No ponto</button>' +
      '<button class="opt" type="button" data-effort="pesado">Pesado</button>' +
      notes +
      '<button class="cta" id="salvar-dia" type="button">Marcar dia feito</button>';
    var effort = 'noponto';
    Array.prototype.forEach.call(app().querySelectorAll('[data-effort]'), function (btn) {
      btn.onclick = function () { effort = btn.getAttribute('data-effort'); };
    });
    $('salvar-dia').onclick = function () {
      var rec = dayRecord(pid);
      var noteMap = {};
      Array.prototype.forEach.call(app().querySelectorAll('[data-note]'), function (el) { noteMap[el.getAttribute('data-note')] = el.value.slice(0, 160); });
      rec[dia.dia] = {
        done: true,
        planoB: !!(timer && timer.planoB),
        effort: effort,
        notes: noteMap,
        at: new Date().toISOString()
      };
      saveState();
      timer = null;
      show('hoje');
    };
  }

  function renderProgresso() {
    var pid = state.active;
    var plan = product(pid);
    var rec = dayRecord(pid);
    var days = plan.dias || [];
    var done = days.filter(function (d) { return rec[d.dia] && rec[d.dia].done; });
    var streak = 0;
    var nums = done.map(function (d) { return d.dia; }).sort(function (a, b) { return a - b; });
    if (nums.length) {
      streak = 1;
      for (var i = nums.length - 1; i > 0; i--) {
        if (nums[i] === nums[i - 1] + 1) streak += 1;
        else break;
      }
    }
    var squares = days.map(function (d) {
      var item = rec[d.dia];
      var cls = item && item.done ? (item.planoB ? 'sq b' : 'sq done') : 'sq';
      return '<div class="' + cls + '">' + d.dia + '</div>';
    }).join('');
    app().innerHTML = banner() + '<h1>Progresso</h1>' +
      '<p>Sequência atual: <b>' + streak + '</b></p>' +
      '<p>Dias feitos: <b>' + done.length + '</b> de ' + days.length + '</p>' +
      '<div class="grid">' + squares + '</div>' +
      '<p class="muted">O quadrado cheio é treino completo. A borda é Plano B. Faltou um dia? Não recomece. Siga do próximo dia não feito.</p>' +
      legalFooter();
  }

  function renderBiblioteca() {
    var groups = {};
    var list = [];
    Object.keys(data.biblioteca.exercicios).forEach(function (id) {
      var ex = data.biblioteca.exercicios[id];
      var allowed = state.preview || (product(state.active).exercicios_usados || []).indexOf(id) !== -1 || ownedExercise(id);
      if (!allowed) return;
      groups[ex.grupo || 'outros'] = true;
      if (onlyNoJump && !ex.sem_pulo) return;
      if (libraryFilter && ex.grupo !== libraryFilter) return;
      list.push(ex);
    });
    var options = '<option value="">Todos os grupos</option>' + Object.keys(groups).sort().map(function (g) {
      return '<option' + (g === libraryFilter ? ' selected' : '') + '>' + esc(g) + '</option>';
    }).join('');
    var cards = list.map(function (ex) {
      return '<button class="opt ex-opt" type="button" data-ex="' + esc(ex.id) + '">' + figura(ex.id) + '<span>' + esc(ex.nome) + '</span></button>';
    }).join('');
    var sheet = '';
    if (openExercise && data.biblioteca.exercicios[openExercise]) {
      var ex = data.biblioteca.exercicios[openExercise];
      sheet = '<div class="card">' + figura(ex.id) + '<h2>' + esc(ex.nome) + '</h2><p>' + (ex.execucao || []).map(esc).join('</p><p>') +
        '</p><p><b>Cuidado.</b> ' + esc(ex.cuidado) + '</p><p><b>Mais fácil.</b> ' + esc(ex.mais_facil) +
        '</p><p><b>Mais difícil.</b> ' + esc(ex.mais_dificil) + '</p></div>';
    }
    app().innerHTML = banner() + '<h1>Biblioteca</h1>' +
      '<select class="field" id="grupo">' + options + '</select>' +
      '<label class="check"><input type="checkbox" id="sem-pulo"' + (onlyNoJump ? ' checked' : '') + '> Sem pulo</label>' +
      '<div class="lib-grid">' + cards + '</div>' + sheet +
      legalFooter();
    $('grupo').onchange = function () { libraryFilter = $('grupo').value; openExercise = ''; renderBiblioteca(); };
    $('sem-pulo').onchange = function () { onlyNoJump = $('sem-pulo').checked; renderBiblioteca(); };
    Array.prototype.forEach.call(app().querySelectorAll('[data-ex]'), function (btn) {
      btn.onclick = function () { openExercise = btn.getAttribute('data-ex'); renderBiblioteca(); };
    });
  }
  function ownedExercise(id) {
    return FILES.some(function (pid) {
      var plan = data[pid];
      return plan && plan.exercicios_usados && owned(pid) && plan.exercicios_usados.indexOf(id) !== -1;
    });
  }

  function planSelect(current) {
    return '<label class="muted" for="plano-select">Plano</label><select class="field" id="plano-select">' +
      PLANOS.map(function (id) {
        var plan = product(id);
        if (!plan) return '';
        return '<option value="' + id + '"' + (id === current ? ' selected' : '') + '>' + esc(plan.nome) + '</option>';
      }).join('') + '</select>';
  }
  function choosePlan(id) {
    if (PLANOS.indexOf(id) === -1 || !product(id)) return;
    state.active = id;
    saveState();
    var url = new URL(location.href);
    url.searchParams.set('plano', id);
    history.replaceState(null, '', url.pathname + url.search);
    show('hoje');
  }
  function legalFooter() {
    var email = (data.comum && data.comum.suporte_email) || 'airton@senacomercial.com';
    return '<footer class="note">' + esc(data.comum.seguranca.rodape) +
      '<br>SENA EXPANSÃO COMERCIAL LTDA (Sena Comercial) · CNPJ 62.543.744/0001-00 · <a href="/pages/retomada14/termos">Termos de Uso</a> · <a href="/pages/retomada14/privacidade">Política de Privacidade</a> · <a href="mailto:' + esc(email) + '">' + esc(email) + '</a></footer>';
  }
  function renderPlanos() {
    var cards = PLANOS.map(function (id) {
      var plan = product(id);
      if (!plan) return '';
      return '<div class="card"><h2>' + esc(plan.nome) + '</h2><p>' + esc(plan.subtitulo || '') + '</p>' +
        '<button class="cta" type="button" data-ativar="' + id + '">' + (state.active === id ? 'Plano ativo' : 'Usar este plano') + '</button>' +
        '<p class="muted">Guia em revisão. O passo a passo está na biblioteca.</p></div>';
    }).join('');
    app().innerHTML = banner() + '<h1>Meus planos</h1>' +
      planSelect(state.active) +
      '<p class="muted">Sugestão: Arrancada, se você tiver, depois o Retomada 14 e então o Turbo.</p>' + cards +
      legalFooter();
    if ($('plano-select')) $('plano-select').onchange = function () { choosePlan($('plano-select').value); };
    Array.prototype.forEach.call(app().querySelectorAll('[data-ativar]'), function (btn) {
      btn.onclick = function () { choosePlan(btn.getAttribute('data-ativar')); };
    });
  }

  function renderAjuda() {
    var seg = data.comum.seguranca;
    app().innerHTML = banner() + '<h1>Segurança e ajuda</h1>' +
      '<div class="warn">' + esc(seg.aviso_medico) + '</div>' +
      '<h2>Pare agora se sentir</h2><ul class="list">' + seg.pare_agora.map(function (item) { return '<li>' + esc(item) + '</li>'; }).join('') + '</ul>' +
      '<p>' + esc(seg.pare_agora_acao) + '</p>' +
      '<h2>Antes de treinar, converse com um médico se houver</h2><ul class="list">' + seg.procure_orientacao.map(function (item) { return '<li>' + esc(item) + '</li>'; }).join('') + '</ul>' +
      '<p>' + esc(seg.dor_muscular) + '</p>' +
      '<p>' + esc(seg.esforco) + '</p>' +
      '<p>Dúvidas ou suporte: <a href="mailto:' + esc(data.comum.suporte_email || '') + '">' + esc(data.comum.suporte_email || '') + '</a></p>' +
      '<label class="check"><input type="checkbox" id="voz"' + (state.profile.voz ? ' checked' : '') + '> Falar o nome do exercício</label>' +
      '<button class="ghost" id="voltar-hoje" type="button">Voltar para hoje</button>' +
      legalFooter();
    $('voz').onchange = function () { state.profile.voz = $('voz').checked; saveState(); };
    $('voltar-hoje').onclick = function () { show('hoje'); };
  }

  function boot() {
    Promise.all(FILES.map(function (name) {
      return fetch(CONTENT + name + '.json').then(function (r) { return r.json(); }).then(function (json) { data[name] = json; });
    })).then(loadState).then(function () {
      var plano = new URLSearchParams(location.search).get('plano') || '';
      if (PLANOS.indexOf(plano) !== -1) state.active = plano;
      state.products = PLANOS.slice();
      state.preview = false;
      saveState();
      enterApp();
      if ('serviceWorker' in navigator) {
        var script = '/pages/retomada14/app/sw.js';
        navigator.serviceWorker.register(script, { scope: '/pages/retomada14/app' }).catch(function () {
          return navigator.serviceWorker.register(script);
        }).catch(function () {});
      }
    }).catch(function () {
      app().innerHTML = '<h1>Não foi possível abrir o app</h1><p>Tente de novo com internet na primeira vez.</p>';
    });
  }

  $('nav').addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    show(btn.getAttribute('data-go'));
  });

  boot();
})();
