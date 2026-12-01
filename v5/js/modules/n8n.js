/**
 * MetaFold Mobile Terminal v5 - n8n Webhook, OMERO Session Auth, Local Storage & AI Assistant Module
 */

import { ref, computed } from 'https://unpkg.com/vue@3/dist/vue.esm-browser.prod.js';
import { formatFieldValue } from '../utils/helpers.js';

export function createN8n({
  config,
  auth,
  tr,
  flash,
  currentTemplate,
  formData,
  generalNote,
  activeIntegrations,
  integrationOn,
  applyCapabilities,
  resetWizard,
  openSettings
}) {
  const n8nTestStatus = ref(null);
  const isTestingN8n = ref(false);
  const isSubmitting = ref(false);
  const sendError = ref('');
  const serverEchoData = ref(null);
  const submitMode = ref('');
  const aiDraft = ref(null);
  const editingAiField = ref(null);
  const sent = ref(false);
  const localProjectName = ref('');

  const testN8nConnection = async () => {
    if (!config.value.n8nWebhookUrl) {
      n8nTestStatus.value = {
        ok: false,
        message: 'Keine URL angegeben',
        details: 'Bitte trage zuerst eine gültige n8n Webhook-URL ein.'
      };
      return;
    }
    isTestingN8n.value = true;
    n8nTestStatus.value = null;
    const url = config.value.n8nWebhookUrl.trim();

    if (window.location.protocol === 'https:' && url.startsWith('http:')) {
      n8nTestStatus.value = {
        ok: false,
        message: 'Mixed-Content-Blockade (HTTPS -> HTTP)',
        details: 'Die PWA läuft über HTTPS. Browser blockieren unverschlüsselte HTTP-Verbindungen. Bitte binde n8n über HTTPS an.'
      };
      isTestingN8n.value = false;
      return;
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ping', client: 'MetaFold Mobile Terminal v5' })
      });

      if (!res.ok) {
        n8nTestStatus.value = {
          ok: false,
          message: `HTTP-Fehler ${res.status}`,
          details: res.status === 404
            ? 'Webhook nicht gefunden (HTTP 404). Prüfe die URL und stelle sicher, dass der Workflow in n8n auf „Active“ steht.'
            : `n8n antwortete mit Fehlerstatus HTTP ${res.status}.`
        };
        return;
      }

      const data = await res.json().catch(() => null);
      if (applyCapabilities && Array.isArray(data?.capabilities) && data.capabilities.length > 0) {
        applyCapabilities(data.capabilities, data.server_name);
      }
      n8nTestStatus.value = {
        ok: true,
        message: data?.message || 'Verbindung zu n8n erfolgreich!',
        details: data?.capabilities?.length
          ? `Erkannte Module: ${data.capabilities.join(', ')}`
          : 'Der Webhook ist erreichbar und antwortet mit korrekten CORS-Headern.'
      };
    } catch (err) {
      const isFetchFail = err.message && (err.message.includes('Failed to fetch') || err.message.includes('NetworkError'));
      n8nTestStatus.value = {
        ok: false,
        message: isFetchFail ? 'Verbindungsfehler (Failed to fetch)' : ('Fehler: ' + err.message),
        details: 'Prüfe ob der n8n-Workflow aktiv ist, das Gerät im richtigen Netzwerk ist und HTTPS/CORS korrekt konfiguriert sind.'
      };
    } finally {
      isTestingN8n.value = false;
    }
  };

  const aiDraftRows = computed(() => {
    if (!aiDraft.value || !aiDraft.value.metadata) return [];
    return Object.entries(aiDraft.value.metadata)
      .filter(([k, v]) => v !== '' && v != null && (!Array.isArray(v) || v.length > 0))
      .map(([key, value]) => {
        const field = currentTemplate.value?.fields.find(f => f.key === key) || { key, label: key, type: 'text' };
        return {
          key,
          label: field.label || key,
          field,
          value: formatFieldValue(field, value, tr)
        };
      });
  });

  const toggleAiMulti = (key, opt) => {
    if (!aiDraft.value) return;
    if (!aiDraft.value.metadata) aiDraft.value.metadata = {};
    const arr = Array.isArray(aiDraft.value.metadata[key]) ? [...aiDraft.value.metadata[key]] : [];
    const idx = arr.indexOf(opt);
    if (idx >= 0) arr.splice(idx, 1);
    else arr.push(opt);
    aiDraft.value.metadata[key] = arr;
  };

  const buildTemplatePayload = (tpl) => ({
    id: tpl.id,
    name: tpl.name,
    category: tpl.category,
    description: tpl.description || '',
    fields: (tpl.fields || []).map((f, idx) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      origType: f.origType || f.type,
      required: !!f.required,
      position: f.position ?? (idx + 1),
      unit: f.unit,
      useForFilename: !!f.useForFilename,
      options: f.options || [],
      description: f.description || ''
    })),
    raw: tpl.raw || null
  });

  const needsOmeroPasswordNow = computed(() => {
    if (!integrationOn('omero')) return false;
    const storedOnServer = Boolean(auth.currentUser.value?.omero_credentials_stored);
    if (storedOnServer && !auth.showOmeroCredsOverride.value) return false;
    return !auth.omeroSessionCreds.value?.password;
  });

  const buildIntegrationExtras = () => {
    const extras = {};
    if (integrationOn('omero')) {
      const creds = auth.omeroSessionCreds.value || {};
      if (creds.password || (auth.showOmeroCredsOverride.value && creds.username)) {
        extras.omero = {
          username: (creds.username || auth.currentUser.value?.omero_username || auth.currentUser.value?.id || '').trim(),
          password: creds.password || ''
        };
      }
    }
    if (integrationOn('local_storage')) {
      extras.local_storage = {
        relative_path: (auth.currentUserLocalPath.value || '').trim(),
        project_name: (localProjectName.value || '').trim()
      };
    }
    return extras;
  };

  const validateBeforeExecution = (mode) => {
    if (mode === 'ai_assistant') return true;
    if (needsOmeroPasswordNow.value) {
      sendError.value = tr('omero.passwordRequired') || 'OMERO ist aktiv, aber es ist kein Passwort auf dem Server hinterlegt. Bitte OMERO-Passwort für diese Sitzung eingeben (wird bei Abmeldung gelöscht) oder OMERO abwählen.';
      return false;
    }
    return true;
  };

  const sendPayload = async (mode = 'direct') => {
    if (!auth.currentUser.value) {
      auth.openLogin();
      return;
    }
    if (!config.value.n8nWebhookUrl) {
      alert(tr('settings.n8nMissing') || 'Bitte trage in den Einstellungen (⚙️) eine n8n Webhook URL ein.');
      if (openSettings) openSettings();
      return;
    }
    sendError.value = '';
    if (!validateBeforeExecution(mode)) return;

    isSubmitting.value = true;
    serverEchoData.value = null;
    submitMode.value = mode;

    try {
      const payload = {
        action: mode,
        timestamp: new Date().toISOString(),
        auth: {
          userId: auth.currentUser.value.id,
          badge_id: auth.currentUser.value.badge_id,
          pin: auth.currentUser.value.pin
        },
        user: {
          id: auth.currentUser.value.id,
          name: auth.currentUser.value.name
        },
        template: buildTemplatePayload(currentTemplate.value),
        metadata: formData.value,
        general_note: generalNote.value,
        integrations: Object.fromEntries(activeIntegrations.value.map(i => [i.id, integrationOn(i.id)])),
        ...buildIntegrationExtras()
      };

      const res = await fetch(config.value.n8nWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const echo = await res.json().catch(() => null);
      serverEchoData.value = echo;

      if (!res.ok) {
        const errDetail = echo?.message || echo?.error?.message || echo?.error || ('HTTP ' + res.status);
        throw new Error(errDetail);
      }

      if (echo && (echo.status === 'error' || echo.is_auth_error || echo.error)) {
        const errDetail = echo.message || echo.error?.message || echo.error || 'Server-Fehler in n8n';
        throw new Error(errDetail);
      }

      if (mode === 'ai_assistant') {
        if (echo && (echo.ai_draft || echo.draft || echo.status === 'ai_draft')) {
          const d = echo.ai_draft || echo.draft || {};
          if (typeof d === 'string') {
            aiDraft.value = {
              title: echo.title || currentTemplate.value?.name || '',
              metadata: { ...formData.value },
              additional_notes: d
            };
          } else {
            aiDraft.value = {
              title: d.title || (echo.title ?? currentTemplate.value?.name ?? ''),
              metadata: (d.metadata && typeof d.metadata === 'object') ? { ...d.metadata } : { ...formData.value },
              additional_notes: d.additional_notes || d.notes || d.text || ''
            };
          }
          editingAiField.value = null;
        } else {
          throw new Error(echo?.message || 'KI-Assistent hat keinen Entwurf zurückgegeben.');
        }
      } else {
        sent.value = true;
        if (auth.autoLogoutAfterSend.value) {
          setTimeout(() => {
            auth.logout();
            if (resetWizard) resetWizard();
          }, 2500);
        }
      }
    } catch (err) {
      let msg = err.message || '';
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
        msg = 'Verbindungsfehler (Failed to fetch) oder unvollständige Antwort aus n8n.';
      }
      sendError.value = (tr('alerts.sendError') || 'Fehler beim Senden') + ': ' + msg;
    } finally {
      isSubmitting.value = false;
    }
  };

  const approveAiDraft = async () => {
    if (!auth.currentUser.value) {
      auth.openLogin();
      return;
    }
    if (!config.value.n8nWebhookUrl) return;
    sendError.value = '';
    if (!validateBeforeExecution('approve_and_create')) return;

    isSubmitting.value = true;

    try {
      if (aiDraft.value?.metadata) {
        formData.value = { ...formData.value, ...aiDraft.value.metadata };
      }
      const payload = {
        action: 'approve_and_create',
        timestamp: new Date().toISOString(),
        auth: {
          userId: auth.currentUser.value.id,
          badge_id: auth.currentUser.value.badge_id,
          pin: auth.currentUser.value.pin
        },
        user: {
          id: auth.currentUser.value.id,
          name: auth.currentUser.value.name
        },
        template: buildTemplatePayload(currentTemplate.value),
        metadata: aiDraft.value?.metadata || formData.value,
        general_note: generalNote.value,
        ai_draft: aiDraft.value,
        integrations: Object.fromEntries(activeIntegrations.value.map(i => [i.id, integrationOn(i.id)])),
        ...buildIntegrationExtras()
      };

      const res = await fetch(config.value.n8nWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const echo = await res.json().catch(() => null);
      serverEchoData.value = echo;

      if (!res.ok || (echo && (echo.status === 'error' || echo.is_auth_error || echo.error))) {
        const errDetail = echo?.message || echo?.error?.message || echo?.error || ('HTTP ' + res.status);
        throw new Error(errDetail);
      }

      aiDraft.value = null;
      editingAiField.value = null;
      sent.value = true;

      if (auth.autoLogoutAfterSend.value) {
        setTimeout(() => {
          auth.logout();
          if (resetWizard) resetWizard();
        }, 2500);
      }
    } catch (err) {
      let msg = err.message || '';
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
        msg = 'Verbindungsfehler (Failed to fetch). Bitte prüfe in den Einstellungen (⚙️), ob n8n erreichbar und der Workflow aktiv ist.';
      }
      sendError.value = (tr('alerts.sendError') || 'Fehler beim Senden') + ': ' + msg;
    } finally {
      isSubmitting.value = false;
    }
  };

  const discardAiDraft = () => {
    aiDraft.value = null;
    editingAiField.value = null;
  };

  return {
    n8nTestStatus,
    isTestingN8n,
    testN8nConnection,
    isSubmitting,
    sendError,
    serverEchoData,
    submitMode,
    aiDraft,
    editingAiField,
    aiDraftRows,
    toggleAiMulti,
    sent,
    localProjectName,
    needsOmeroPasswordNow,
    sendPayload,
    approveAiDraft,
    discardAiDraft
  };
}
