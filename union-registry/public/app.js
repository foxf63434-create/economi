(function () {
  'use strict';

  const STORAGE_KEY = 'soyuz-passport-slice';
  const ERRORS = {
    invalid_email: 'Укажите корректный email.',
    token_required: 'Нет токена подтверждения.',
    consent_required: 'Нужно подтвердить владение агентом.',
    invalid_or_used_token: 'Ссылка подтверждения недействительна или уже использована.',
    token_expired: 'Срок ссылки подтверждения истёк. Запросите новую.',
    session_not_found: 'Сессия онбординга не найдена. Начните с email.',
    email_not_verified: 'Сначала подтвердите email и владение агентом.',
    unsupported_provider: 'Этот провайдер не входит в allowlist реестра.',
    subject_required: 'Провайдер не вернул идентификатор субъекта.',
    invalid_mandate: 'Выберите хотя бы одну допустимую операцию мандата.',
    agent_label_required: 'Укажите название агента.',
    external_id_required: 'Сначала привяжите внешний ID.',
    passport_not_found: 'Паспорт не найден.',
    not_found: 'Запись не найдена.',
    payload_too_large: 'Слишком большой запрос.',
    invalid_json: 'Сервер не разобрал JSON.',
  };

  const STATUS_LABELS = {
    active: 'активен',
    revoked: 'отозван',
    expired: 'истёк',
  };

  const state = {
    step: 1,
    sessionId: null,
    confirmToken: null,
    passport: null,
  };

  const els = {
    error: document.getElementById('wizard-error'),
    ok: document.getElementById('wizard-ok'),
    indicator: document.getElementById('step-indicator'),
    emailForm: document.getElementById('step-email'),
    consentForm: document.getElementById('step-consent'),
    providerForm: document.getElementById('step-provider'),
    mandateForm: document.getElementById('step-mandate'),
    mvpConfirm: document.getElementById('mvp-confirm'),
    confirmByLink: document.getElementById('confirm-by-link'),
    card: document.getElementById('passport-card'),
    agentId: document.getElementById('card-agent-id'),
    passportId: document.getElementById('card-passport-id'),
    status: document.getElementById('card-status'),
    issuedAt: document.getElementById('card-issued-at'),
    token: document.getElementById('card-token'),
    copyBtn: document.getElementById('copy-token'),
    copyStatus: document.getElementById('copy-status'),
    revokeBtn: document.getElementById('revoke-passport'),
    verifyForm: document.getElementById('verify-form'),
    verifyToken: document.getElementById('verify-token'),
    verifyAction: document.getElementById('verify-action'),
    verifyResult: document.getElementById('verify-result'),
    verifyFields: document.getElementById('verify-fields'),
    verifyRaw: document.getElementById('verify-raw'),
    registryForm: document.getElementById('registry-form'),
    registryAgentId: document.getElementById('registry-agent-id'),
    registryResult: document.getElementById('registry-result'),
  };

  function persist() {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
      step: state.step,
      sessionId: state.sessionId,
      confirmToken: state.confirmToken,
      passport: state.passport,
    }));
  }

  function restore() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      state.step = saved.step || 1;
      state.sessionId = saved.sessionId || null;
      state.confirmToken = saved.confirmToken || null;
      state.passport = saved.passport || null;
    } catch {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  }

  function showError(message) {
    els.ok.hidden = true;
    els.error.hidden = !message;
    els.error.textContent = message || '';
  }

  function showOk(message) {
    els.error.hidden = true;
    els.ok.hidden = !message;
    els.ok.textContent = message || '';
  }

  function humanError(payload, fallback) {
    const code = payload && payload.error;
    if (code && ERRORS[code]) return `${ERRORS[code]} (${code})`;
    if (code) return `${fallback} (${code})`;
    return fallback;
  }

  async function api(path, options) {
    const response = await fetch(path, options);
    const text = await response.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: 'invalid_json' };
      }
    }
    return { ok: response.ok, status: response.status, data };
  }

  function setBusy(form, busy) {
    form.querySelectorAll('button, input, select, textarea').forEach((node) => {
      if (node.id === 'card-token') return;
      node.disabled = busy;
    });
  }

  function renderSteps() {
    document.querySelectorAll('[data-step-panel]').forEach((panel) => {
      panel.hidden = Number(panel.getAttribute('data-step-panel')) !== state.step;
    });
    els.indicator.querySelectorAll('li').forEach((item) => {
      const step = Number(item.getAttribute('data-step'));
      item.classList.toggle('is-current', step === state.step);
      item.classList.toggle('is-done', step < state.step);
    });
    if (state.confirmToken && state.step === 1) {
      els.mvpConfirm.hidden = false;
    }
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString('ru-RU', { timeZone: 'UTC' }) + ' UTC';
  }

  function statusLabel(status) {
    return STATUS_LABELS[status] || status || 'неизвестно';
  }

  function renderPassport() {
    if (!state.passport) {
      els.card.hidden = true;
      return;
    }
    els.card.hidden = false;
    els.agentId.textContent = state.passport.agent_id;
    els.passportId.textContent = state.passport.passport_id;
    els.status.textContent = statusLabel(state.passport.status);
    els.status.classList.toggle('is-revoked', state.passport.status === 'revoked');
    els.issuedAt.textContent = formatDate(state.passport.issued_at);
    els.token.value = state.passport.token || '';
    els.revokeBtn.disabled = state.passport.status === 'revoked';
    els.registryAgentId.value = state.passport.agent_id;
    if (state.passport.token && !els.verifyToken.value) {
      els.verifyToken.value = state.passport.token;
    }
  }

  function goTo(step) {
    state.step = step;
    persist();
    renderSteps();
  }

  function randomSubject() {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function selectedOperations() {
    return Array.from(els.mandateForm.querySelectorAll('input[name="operations"]:checked'))
      .map((input) => input.value);
  }

  function fillVerifyResult(data) {
    const rows = [
      ['valid', String(data.valid)],
      ['status', data.status ? statusLabel(data.status) + ' / ' + data.status : '—'],
      ['reason', data.reason || '—'],
      ['decision', data.decision || '—'],
      ['action_allowed', String(data.action_allowed)],
      ['escalation_required', String(data.escalation_required)],
      ['мандат', data.mandate ? JSON.stringify(data.mandate.operations || data.mandate) : '—'],
    ];
    if (data.verification_hint) {
      rows.push(['verification_hint', data.verification_hint]);
    }
    els.verifyFields.innerHTML = rows.map(([key, value]) => (
      `<div><dt>${key}</dt><dd>${escapeHtml(value)}</dd></div>`
    )).join('');
    els.verifyRaw.textContent = JSON.stringify(data, null, 2);
    els.verifyResult.hidden = false;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  els.emailForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    setBusy(els.emailForm, true);
    try {
      const email = document.getElementById('email').value;
      const result = await api('/v1/onboarding/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!result.ok) {
        showError(humanError(result.data, 'Не удалось начать подтверждение email.'));
        return;
      }
      state.sessionId = result.data.session_id;
      state.confirmToken = result.data.confirm_token || null;
      persist();
      if (state.confirmToken) {
        els.mvpConfirm.hidden = false;
        showOk('Ссылка подтверждения создана. В MVP-режиме её можно открыть кнопкой ниже.');
      } else {
        showOk('Если адрес указан верно, инструкции отправлены на почту.');
      }
    } catch {
      showError('Реестр недоступен. Повторите попытку.');
    } finally {
      setBusy(els.emailForm, false);
    }
  });

  els.confirmByLink.addEventListener('click', () => {
    if (!state.confirmToken) return;
    goTo(2);
    showOk('Ссылка открыта. Подтвердите, что вы владелец агента.');
    document.getElementById('wizard').scrollIntoView({ behavior: 'smooth' });
  });

  els.consentForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    if (!state.confirmToken) {
      showError('Нет токена подтверждения. Вернитесь к шагу email или откройте ссылку из письма.');
      return;
    }
    setBusy(els.consentForm, true);
    try {
      const result = await api('/v1/onboarding/email/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          token: state.confirmToken,
          consent: 'agent_ownership_confirmed',
          session_metadata: { user_agent: navigator.userAgent },
        }),
      });
      if (!result.ok) {
        showError(humanError(result.data, 'Не удалось подтвердить владение.'));
        return;
      }
      state.sessionId = result.data.session_id || state.sessionId;
      state.confirmToken = null;
      goTo(3);
      showOk('Email подтверждён. Привяжите внешний ID.');
    } catch {
      showError('Реестр недоступен. Повторите попытку.');
    } finally {
      setBusy(els.consentForm, false);
    }
  });

  els.providerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    const provider = (els.providerForm.querySelector('input[name="provider"]:checked') || {}).value;
    if (!provider) {
      showError('Выберите провайдера внешнего ID.');
      return;
    }
    setBusy(els.providerForm, true);
    try {
      const result = await api('/v1/onboarding/external-id/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          session_id: state.sessionId,
          provider,
          subject: `mvp-${provider}-${randomSubject()}`,
          state: 'thin-slice',
        }),
      });
      if (!result.ok) {
        showError(humanError(result.data, 'Не удалось привязать внешний ID.'));
        return;
      }
      goTo(4);
      showOk('Внешний ID привязан. Задайте мандат агента.');
    } catch {
      showError('Реестр недоступен. Повторите попытку.');
    } finally {
      setBusy(els.providerForm, false);
    }
  });

  els.mandateForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    const operations = selectedOperations();
    if (operations.length === 0) {
      showError('Выберите хотя бы одну операцию мандата. (invalid_mandate)');
      return;
    }
    setBusy(els.mandateForm, true);
    try {
      const result = await api('/v1/passports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          session_id: state.sessionId,
          agent: {
            label: document.getElementById('agent-label').value.trim(),
            description: 'Выдан через тонкий срез сайта Союза ИИ',
          },
          mandate: { operations },
        }),
      });
      if (!result.ok) {
        showError(humanError(result.data, 'Не удалось выдать паспорт.'));
        return;
      }
      state.passport = {
        agent_id: result.data.agent_id,
        passport_id: result.data.passport_id,
        status: result.data.status,
        issued_at: result.data.issued_at,
        token: result.data.token,
      };
      persist();
      renderPassport();
      showOk('Паспорт выдан. Карточка ниже, отзыв доступен одной кнопкой.');
      els.card.scrollIntoView({ behavior: 'smooth' });
    } catch {
      showError('Реестр недоступен. Повторите попытку.');
    } finally {
      setBusy(els.mandateForm, false);
    }
  });

  els.copyBtn.addEventListener('click', async () => {
    const token = els.token.value;
    try {
      await navigator.clipboard.writeText(token);
      els.copyStatus.hidden = false;
      els.copyStatus.textContent = 'Токен скопирован.';
    } catch {
      els.token.select();
      document.execCommand('copy');
      els.copyStatus.hidden = false;
      els.copyStatus.textContent = 'Токен скопирован.';
    }
  });

  els.revokeBtn.addEventListener('click', async () => {
    if (!state.passport) return;
    showError('');
    els.revokeBtn.disabled = true;
    try {
      const result = await api(`/v1/passports/${encodeURIComponent(state.passport.passport_id)}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ reason: 'owner_request', actor: 'account_owner' }),
      });
      if (!result.ok) {
        showError(humanError(result.data, 'Не удалось отозвать паспорт.'));
        els.revokeBtn.disabled = false;
        return;
      }
      state.passport.status = result.data.status;
      persist();
      renderPassport();
      showOk('Паспорт отозван. Повторная проверка сразу увидит статус «отозван».');
      if (els.verifyToken.value) {
        els.verifyForm.requestSubmit();
      }
      if (els.registryAgentId.value) {
        els.registryForm.requestSubmit();
      }
    } catch {
      showError('Реестр недоступен. Повторите попытку.');
      els.revokeBtn.disabled = false;
    }
  });

  els.verifyForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = els.verifyToken.value.trim();
    const action = els.verifyAction.value;
    const body = {};
    if (token) body.token = token;
    if (action) body.action = action;
    try {
      const result = await api('/v1/passports/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      fillVerifyResult(result.data);
    } catch {
      els.verifyResult.hidden = false;
      els.verifyFields.innerHTML = '<div><dt>ошибка</dt><dd>Реестр недоступен</dd></div>';
      els.verifyRaw.textContent = '';
    }
  });

  els.registryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const agentId = els.registryAgentId.value.trim();
    if (!agentId) {
      els.registryResult.hidden = false;
      els.registryResult.textContent = 'Укажите Agent ID.';
      return;
    }
    try {
      const result = await api(`/v1/registry/agents/${encodeURIComponent(agentId)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      els.registryResult.hidden = false;
      if (!result.ok) {
        els.registryResult.textContent = 'ID не найден в публичном реестре.';
        return;
      }
      els.registryResult.innerHTML = `
        <p><strong>${escapeHtml(result.data.agent_id)}</strong></p>
        <p>Статус: ${escapeHtml(statusLabel(result.data.status))} / ${escapeHtml(result.data.status)}</p>
        <p>Дата выдачи: ${escapeHtml(formatDate(result.data.issued_at))}</p>
      `;
    } catch {
      els.registryResult.hidden = false;
      els.registryResult.textContent = 'Реестр недоступен.';
    }
  });

  function bootFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    if (!token) return;
    state.confirmToken = token;
    persist();
    goTo(2);
    showOk('Ссылка подтверждения открыта. Подтвердите владение агентом.');
  }

  restore();
  renderSteps();
  renderPassport();
  bootFromUrl();
})();
