/**
 * MetaFold Mobile Terminal v5 - Speech Recognition Module
 * Supports: Deepgram Nova-3 Live WebSocket, Whisper (n8n Webhook), and Browser Web Speech API
 */

import { ref } from 'https://unpkg.com/vue@3/dist/vue.esm-browser.prod.js';
import { load, save, formatTimer } from '../utils/helpers.js';

export function createSpeech({ tr, flash, config, lang, formData, generalNote, currentTemplate, openSettings, onSpeechFinished }) {
  const speechMode = ref(load('metafold_speech_mode', 'browser'));
  const setSpeechMode = (m) => {
    speechMode.value = m;
    save('metafold_speech_mode', m);
  };

  const activeSpeechField = ref(null);
  const isRecordingAudio = ref(false);
  const isTranscribing = ref(false);
  const recordingTarget = ref(null);
  const recordingSeconds = ref(0);

  let timerInterval = null;
  let mediaRecorder = null;
  let audioStream = null;
  let audioChunks = [];
  let isStartingAudio = false;
  let pendingStopAudio = false;

  // Deepgram Live WebSocket state
  let dgSocket = null;
  let dgCommitted = '';
  let dgTarget = null;
  let dgGotAnyText = false;
  let dgCloseTimer = null;

  // Browser Web Speech state
  let rec = null;
  let target = null;
  let wantOn = false;
  let committed = '';
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  const getVal = (k) => (k === '__general' ? generalNote.value : (formData.value[k] || ''));
  const setVal = (k, v) => {
    if (k === '__general') generalNote.value = v;
    else formData.value[k] = v;
  };
  const join = (a, b) => [a, b].filter(Boolean).join(' ');

  const isRecordingNow = (key) => {
    if (key == null) {
      return isRecordingAudio.value || !!activeSpeechField.value;
    }
    return ((speechMode.value === 'whisper' || speechMode.value === 'deepgram') && isRecordingAudio.value && recordingTarget.value === key) ||
           (speechMode.value === 'browser' && activeSpeechField.value === key);
  };

  const pickAudioMimeType = () => {
    let mimeType = 'audio/webm;codecs=opus';
    if (!MediaRecorder.isTypeSupported(mimeType)) {
      mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' :
                 MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '';
    }
    return mimeType;
  };

  // --- 0. Deepgram Nova-3 Live Streaming (Direct Browser WebSocket) ---
  const cleanupDeepgram = (finishedKey = null) => {
    clearInterval(timerInterval);
    timerInterval = null;
    clearTimeout(dgCloseTimer);
    dgCloseTimer = null;

    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try { mediaRecorder.stop(); } catch (_) {}
    }
    mediaRecorder = null;

    if (audioStream) {
      audioStream.getTracks().forEach(t => t.stop());
      audioStream = null;
    }

    if (dgSocket) {
      try {
        if (dgSocket.readyState === WebSocket.OPEN || dgSocket.readyState === WebSocket.CONNECTING) {
          dgSocket.close();
        }
      } catch (_) {}
      dgSocket = null;
    }

    const notifyKey = finishedKey || dgTarget || recordingTarget.value;
    isRecordingAudio.value = false;
    isTranscribing.value = false;
    isStartingAudio = false;
    pendingStopAudio = false;
    recordingTarget.value = null;
    dgTarget = null;

    if (notifyKey) onSpeechFinished?.(notifyKey);
  };

  const startDeepgramStreaming = async (key) => {
    if (isStartingAudio || isRecordingAudio.value || isTranscribing.value) return;

    const apiKey = (config.value.deepgramApiKey || '').trim();
    if (!apiKey) {
      flash(tr('voice.deepgramMissing') || 'Bitte trage in den Einstellungen (⚙️) deinen Deepgram API Key ein.', false);
      if (openSettings) openSettings();
      onSpeechFinished?.(key);
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      flash(tr('Kamera und Mikrofon erfordern HTTPS und Browser-Unterstützung.'), false);
      onSpeechFinished?.(key);
      return;
    }

    isStartingAudio = true;
    pendingStopAudio = false;
    dgTarget = key;
    dgCommitted = getVal(key).trim();
    dgGotAnyText = false;
    recordingTarget.value = key;
    recordingSeconds.value = 0;

    try {
      audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });

      if (pendingStopAudio) {
        cleanupDeepgram(key);
        return;
      }

      const dgLang = config.value.deepgramLanguage || 'multi';
      const params = new URLSearchParams({
        model: 'nova-3',
        language: dgLang,
        smart_format: 'true',
        interim_results: 'true',
        endpointing: 'false'
      });
      const wsUrl = `wss://api.deepgram.com/v1/listen?${params.toString()}`;

      // Browser WebSocket auth via Deepgram's official Sec-WebSocket-Protocol ['token', apiKey]
      dgSocket = new WebSocket(wsUrl, ['token', apiKey]);

      dgSocket.onopen = () => {
        if (pendingStopAudio || !audioStream) {
          cleanupDeepgram(key);
          return;
        }

        const mimeType = pickAudioMimeType();
        mediaRecorder = mimeType ? new MediaRecorder(audioStream, { mimeType }) : new MediaRecorder(audioStream);

        mediaRecorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0 && dgSocket && dgSocket.readyState === WebSocket.OPEN) {
            dgSocket.send(e.data);
          }
        };

        mediaRecorder.onstop = () => {
          clearInterval(timerInterval);
          timerInterval = null;
          if (audioStream) {
            audioStream.getTracks().forEach(t => t.stop());
            audioStream = null;
          }
          isRecordingAudio.value = false;

          if (dgSocket && dgSocket.readyState === WebSocket.OPEN) {
            isTranscribing.value = true;
            try {
              dgSocket.send(JSON.stringify({ type: 'CloseStream' }));
            } catch (_) {}
            // Safety timeout in case server does not close socket promptly
            dgCloseTimer = setTimeout(() => {
              if (dgGotAnyText) flash('⚡ ' + (tr('voice.deepgramTranscribed') || 'Mit Deepgram (Nova-3) transkribiert!'));
              cleanupDeepgram(key);
            }, 2200);
          } else {
            cleanupDeepgram(key);
          }
        };

        // Start AFTER WebSocket is open so the very first chunk contains the WebM/Opus container header!
        mediaRecorder.start(250);
        isRecordingAudio.value = true;
        isStartingAudio = false;
        navigator.vibrate?.(45);
        timerInterval = setInterval(() => { recordingSeconds.value++; }, 1000);
      };

      dgSocket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          const transcript = (data.channel?.alternatives?.[0]?.transcript || '').trim();
          if (!transcript) return;
          dgGotAnyText = true;
          if (data.is_final) {
            dgCommitted = join(dgCommitted, transcript);
            setVal(key, dgCommitted);
          } else {
            setVal(key, join(dgCommitted, transcript));
          }
        } catch (err) {
          console.warn('Deepgram message parse warning:', err);
        }
      };

      dgSocket.onerror = (err) => {
        console.error('Deepgram WebSocket error:', err);
        flash(tr('voice.deepgramError') || 'Deepgram Verbindung fehlgeschlagen. Bitte API-Key & Netzwerk prüfen.', false);
        cleanupDeepgram(key);
      };

      dgSocket.onclose = (ev) => {
        if (isTranscribing.value) {
          if (dgGotAnyText) {
            flash('⚡ ' + (tr('voice.deepgramTranscribed') || 'Mit Deepgram (Nova-3) transkribiert!'));
          } else {
            flash(tr('voice.noText') || 'Kein Text erkannt', false);
          }
        } else if (ev.code === 1006 || ev.code === 1008 || ev.code === 4000) {
          flash((tr('voice.deepgramError') || 'Deepgram Verbindung geschlossen') + ` (Code ${ev.code})`, false);
        }
        cleanupDeepgram(key);
      };
    } catch (err) {
      console.error('Deepgram-Startfehler:', err);
      flash((tr('voice.audioFailed') || 'Audio-Aufnahme fehlgeschlagen') + ': ' + err.message, false);
      cleanupDeepgram(key);
    }
  };

  const stopDeepgramStreaming = () => {
    if (isStartingAudio) {
      pendingStopAudio = true;
      return;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      navigator.vibrate?.([30, 40, 30]);
      mediaRecorder.stop();
    } else if (dgSocket) {
      cleanupDeepgram();
    }
  };

  // --- 1. Whisper Audio Recording (MediaRecorder -> n8n Webhook) ---
  const startAudioRecording = async (key) => {
    if (isStartingAudio || isRecordingAudio.value || isTranscribing.value) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      flash(tr('Kamera und Mikrofon erfordern HTTPS und Browser-Unterstützung.'), false);
      return;
    }
    isStartingAudio = true;
    pendingStopAudio = false;
    try {
      audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // Handle very fast PTT release before getUserMedia resolved
      if (pendingStopAudio) {
        audioStream.getTracks().forEach(t => t.stop());
        audioStream = null;
        isStartingAudio = false;
        pendingStopAudio = false;
        onSpeechFinished?.(key);
        return;
      }

      audioChunks = [];
      recordingTarget.value = key;
      recordingSeconds.value = 0;

      const mimeType = pickAudioMimeType();
      mediaRecorder = mimeType ? new MediaRecorder(audioStream, { mimeType }) : new MediaRecorder(audioStream);

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunks.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        clearInterval(timerInterval);
        if (audioStream) {
          audioStream.getTracks().forEach(t => t.stop());
          audioStream = null;
        }
        isRecordingAudio.value = false;

        if (audioChunks.length === 0) {
          recordingTarget.value = null;
          onSpeechFinished?.(key);
          return;
        }

        const blobType = mediaRecorder.mimeType || 'audio/webm';
        const audioBlob = new Blob(audioChunks, { type: blobType });
        await transcribeWithWhisper(audioBlob, key);
      };

      mediaRecorder.start(250);
      isRecordingAudio.value = true;
      isStartingAudio = false;
      navigator.vibrate?.(45);
      timerInterval = setInterval(() => { recordingSeconds.value++; }, 1000);

      if (pendingStopAudio) {
        pendingStopAudio = false;
        stopAudioRecording();
      }
    } catch (err) {
      console.error('Audio-Startfehler:', err);
      flash((tr('voice.audioFailed') || 'Audio-Aufnahme fehlgeschlagen') + ': ' + err.message, false);
      isRecordingAudio.value = false;
      isStartingAudio = false;
      pendingStopAudio = false;
      recordingTarget.value = null;
      onSpeechFinished?.(key);
    }
  };

  const stopAudioRecording = () => {
    if (isStartingAudio) {
      pendingStopAudio = true;
      return;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      navigator.vibrate?.([30, 40, 30]);
      mediaRecorder.stop();
    }
  };

  const transcribeWithWhisper = async (audioBlob, key) => {
    const whisperUrl = config.value.whisperWebhookUrl || config.value.n8nWebhookUrl;
    if (!whisperUrl) {
      flash(tr('settings.whisperMissing') || 'Bitte trage in den Einstellungen (⚙️) eine Whisper Webhook URL ein.', false);
      if (openSettings) openSettings();
      recordingTarget.value = null;
      onSpeechFinished?.(key);
      return;
    }

    isTranscribing.value = true;
    try {
      const formDataPayload = new FormData();
      const ext = audioBlob.type.includes('mp4') ? 'mp4' : 'webm';
      formDataPayload.append('file', audioBlob, `voice_${Date.now()}.${ext}`);
      formDataPayload.append('field', key);
      formDataPayload.append('template_id', currentTemplate.value?.id || '');
      formDataPayload.append('timestamp', new Date().toISOString());

      const res = await fetch(whisperUrl, {
        method: 'POST',
        body: formDataPayload
      });

      if (!res.ok) throw new Error('HTTP ' + res.status);

      const data = await res.json();
      const text = (data.text || data.transcript || data.transcription ||
                   (Array.isArray(data) && data[0] && (data[0].text || data[0].transcript)) || '').trim();

      if (text) {
        const current = getVal(key).trim();
        setVal(key, join(current, text));
        flash('✨ ' + (tr('voice.whisperTranscribed') || 'Mit Whisper transkribiert!'));
      } else {
        console.warn('Keine Text-Rückgabe von Whisper:', data);
        flash(tr('voice.noText') || 'Kein Text erkannt', false);
      }
    } catch (err) {
      console.error('Whisper-Transkriptionsfehler:', err);
      flash((tr('alerts.sendError') || 'Fehler beim Senden') + ' (Whisper): ' + err.message, false);
    } finally {
      isTranscribing.value = false;
      recordingTarget.value = null;
      onSpeechFinished?.(key);
    }
  };

  // --- 2. Browser Speech (Web Speech API) ---
  const startBrowserSpeech = () => {
    rec = new SR();
    rec.lang = lang.value === 'en' ? 'en-US' : 'de-DE';
    rec.continuous = false;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let fin = '', interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript.trim();
        if (e.results[i].isFinal) fin = join(fin, t); else interim = join(interim, t);
      }
      if (fin) committed = join(committed, fin);
      if (target) setVal(target, join(committed, interim));
    };
    rec.onerror = (e) => {
      if (!['no-speech', 'aborted'].includes(e.error)) {
        console.error('Sprachfehler:', e.error);
        wantOn = false;
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          flash(tr('voice.errorPerm'), false);
        } else if (e.error === 'network') {
          flash(tr('voice.errorNetwork'), false);
        } else if (e.error === 'audio-capture') {
          flash(tr('voice.errorCapture'), false);
        } else {
          flash(tr('voice.errorGeneric', { error: e.error }), false);
        }
      }
    };
    rec.onend = () => {
      if (wantOn) {
        try { startBrowserSpeech(); return; } catch (_) {}
      }
      const finishedKey = target;
      wantOn = false;
      target = null;
      activeSpeechField.value = null;
      if (finishedKey) onSpeechFinished?.(finishedKey);
    };
    rec.start();
  };

  const stopBrowserSpeech = () => {
    if (activeSpeechField.value || rec) {
      wantOn = false;
      navigator.vibrate?.([30, 40, 30]);
      try { rec?.stop(); } catch (_) {}
    }
  };

  const startBrowserSpeechFor = (key) => {
    if (!window.isSecureContext) {
      flash(tr('alerts.speechHttps') || 'Spracherkennung erfordert eine sichere Verbindung (HTTPS)!', false);
      onSpeechFinished?.(key);
      return;
    }
    if (!SR) {
      flash(tr('alerts.speechUnsupported') || 'Dieser Browser unterstützt keine direkte Spracherkennung.', false);
      onSpeechFinished?.(key);
      return;
    }
    if (activeSpeechField.value) {
      stopBrowserSpeech();
      return;
    }
    const f = currentTemplate.value?.fields.find(x => x.key === key);
    wantOn = key === '__general' || f?.type === 'textarea';
    target = key;
    committed = getVal(key).trim();
    activeSpeechField.value = key;
    navigator.vibrate?.(45);
    try {
      startBrowserSpeech();
    } catch (e) {
      console.warn(e);
      wantOn = false;
      target = null;
      activeSpeechField.value = null;
      flash(tr('voice.errorGeneric', { error: e.message || 'start failed' }), false);
      onSpeechFinished?.(key);
    }
  };

  const toggleBrowserSpeech = (key) => {
    if (activeSpeechField.value) {
      stopBrowserSpeech();
      return;
    }
    startBrowserSpeechFor(key);
  };

  // Unified start / stop / toggle API (used by UI buttons and Zebra PTT)
  const startSpeech = (key) => {
    if (speechMode.value === 'deepgram') {
      startDeepgramStreaming(key);
    } else if (speechMode.value === 'whisper') {
      startAudioRecording(key);
    } else {
      startBrowserSpeechFor(key);
    }
  };

  const stopSpeech = () => {
    if (speechMode.value === 'deepgram') {
      stopDeepgramStreaming();
    } else if (speechMode.value === 'whisper') {
      stopAudioRecording();
    } else {
      stopBrowserSpeech();
    }
  };

  const handleSpeechAction = (key) => {
    if (speechMode.value === 'deepgram') {
      if (isRecordingAudio.value || isStartingAudio) {
        stopDeepgramStreaming();
      } else {
        startDeepgramStreaming(key);
      }
    } else if (speechMode.value === 'whisper') {
      if (isRecordingAudio.value || isStartingAudio) {
        stopAudioRecording();
      } else {
        startAudioRecording(key);
      }
    } else {
      toggleBrowserSpeech(key);
    }
  };

  return {
    speechMode,
    setSpeechMode,
    activeSpeechField,
    isRecordingAudio,
    isTranscribing,
    recordingTarget,
    recordingSeconds,
    formatTimer,
    isRecordingNow,
    startSpeech,
    stopSpeech,
    handleSpeechAction,
    toggleBrowserSpeech
  };
}
