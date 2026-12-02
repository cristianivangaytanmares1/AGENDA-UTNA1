"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const stores = ["tasks", "subjects", "events", "notes", "profile"];
  const getters = { tasks: "getAllTasks", subjects: "getAllSubjects", events: "getAllEvents", notes: "getAllNotes", profile: "getProfile" };
  const writers = { tasks: "updateTask", subjects: "updateSubject", events: "updateEvent", notes: "updateNote", profile: "saveProfile" };
  let client = null, syncing = false, suppress = false, debounce = null;
  const configured = () => window.supabase?.createClient && /^https:\/\/.+\.supabase\.co$/.test(window.STUDYFLOW_SUPABASE_URL || "") && !!window.STUDYFLOW_SUPABASE_ANON_KEY && !window.STUDYFLOW_SUPABASE_ANON_KEY.includes("PEGA_AQUI");
  const message = (text, error = false) => { const el = $("sfAuthMessage"); if (el) { el.textContent = text; el.style.color = error ? "#ff647c" : "var(--green)"; } };
  const tombKey = userId => `studyflow_tombstones_${userId}`;
  const getTombs = userId => { try { return JSON.parse(localStorage.getItem(tombKey(userId)) || "[]"); } catch { return []; } };
  const saveTombs = (userId, list) => localStorage.setItem(tombKey(userId), JSON.stringify(list));
  function markTomb(userId, entity, id) { const list = getTombs(userId).filter(x => !(x.entity === entity && x.local_id === String(id))); list.push({ entity, local_id: String(id), updated_at: new Date().toISOString() }); saveTombs(userId, list); }
  function clearTomb(userId, entity, id) { saveTombs(userId, getTombs(userId).filter(x => !(x.entity === entity && x.local_id === String(id)))); }
  async function currentUser() { const { data, error } = await client.auth.getUser(); if (error) throw error; return data.user; }
  async function renderSession() {
    if (!client) return;
    const { data, error } = await client.auth.getSession(); if (error) { message(error.message, true); return; }
    const session = data.session;
    const app = $("studyflowApp");
    const panel = $("sfAuthPanel");
    const form = $("sfAuthForm");
    const toggle = $("sfAuthToggle");
    if (app) app.hidden = !session;
    if (form) form.hidden = !!session;
    if (toggle) toggle.hidden = !!session;
    $("sfAuthTitle").textContent = session ? "Cuenta STUDYFLOW" : "Bienvenido a STUDYFLOW";
    $("sfSessionInfo").textContent = session ? `Sesión iniciada: ${session.user.email}` : "Inicia sesión para continuar organizando tus actividades.";
    $("sfSignOut").hidden = !session; $("sfSyncNow").hidden = !session; $("sfSyncNow").disabled = !session;
    if (panel) {
      panel.classList.toggle("sf-authenticated", !!session);
      panel.classList.toggle("sf-logged-out", !session);
      panel.setAttribute("aria-label", session ? "Cuenta y sincronización" : "Acceso a STUDYFLOW");
    }
    if (session && navigator.onLine) syncNow().catch(e => message(`No se pudo sincronizar: ${e.message}`, true));
  }
  async function syncNow() {
    if (!client) { message("No se pudo conectar: revisa la URL y la clave pública de Supabase.", true); return; }
    if (syncing) { message("La sincronización ya está en curso. Espera un momento."); return; }
    if (!navigator.onLine) { message("Sin internet. Los cambios quedan guardados en este dispositivo y se sincronizarán al reconectar."); return; }
    if (!window.StudyFlowDB) { message("La base de datos local todavía está iniciando. Recarga la página e inténtalo de nuevo.", true); return; }
    const user = await currentUser(); if (!user) { message("Inicia sesión para sincronizar.", true); return; }
    syncing = true; const btn = $("sfSyncNow"); if (btn) btn.disabled = true; message("Sincronizando datos…");
    try {
      const localRows = [];
      for (const entity of stores) {
        const result = await StudyFlowDB[getters[entity]]();
        const records = entity === "profile" ? (result ? [result] : []) : (result || []);
        for (const item of records) {
          const id = entity === "profile" ? "main" : String(item.id);
          localRows.push({ user_id: user.id, entity, local_id: id, data: item, deleted: false, updated_at: item.updatedAt || item.updated_at || item.createdAt || new Date().toISOString() });
        }
      }
      const { data: before, error: readError } = await client.from("studyflow_records").select("entity,local_id,data,deleted,updated_at").eq("user_id", user.id);
      if (readError) throw readError;
      const remoteByKey = new Map((before || []).map(r => [`${r.entity}:${r.local_id}`, r]));
      const tombs = getTombs(user.id).map(t => ({ user_id: user.id, entity: t.entity, local_id: t.local_id, data: {}, deleted: true, updated_at: t.updated_at }));
      const candidates = [...localRows, ...tombs];
      const outgoing = candidates.filter(row => {
        const old = remoteByKey.get(`${row.entity}:${row.local_id}`);
        return !old || Date.parse(row.updated_at || 0) >= Date.parse(old.updated_at || 0);
      });
      if (outgoing.length) {
        const { error } = await client.from("studyflow_records").upsert(outgoing, { onConflict: "user_id,entity,local_id" });
        if (error) throw error;
      }
      const { data: remote, error } = await client.from("studyflow_records").select("entity,local_id,data,deleted,updated_at").eq("user_id", user.id);
      if (error) throw error;
      suppress = true;
      for (const row of remote || []) {
        if (!stores.includes(row.entity)) continue;
        if (row.deleted) {
          if (row.entity === "profile") await StudyFlowDB.saveProfile({ id: "main", _deleted: true });
          else await StudyFlowDB[({ tasks: "deleteTask", subjects: "deleteSubject", events: "deleteEvent", notes: "deleteNote" })[row.entity]](toId(row.local_id));
          markTomb(user.id, row.entity, row.local_id);
          continue;
        }
        clearTomb(user.id, row.entity, row.local_id);
        const id = row.entity === "profile" ? "main" : toId(row.local_id);
        await StudyFlowDB[writers[row.entity]]({ ...(row.data || {}), id });
      }
      // Las tombstones ya aplicadas se conservan para impedir que un registro eliminado reaparezca.
      message("Sincronización completada. Tus datos están actualizados.");
    } finally {
      suppress = false;
      syncing = false;
      if (btn) {
        try { btn.disabled = !(await client.auth.getSession()).data.session; }
        catch { btn.disabled = false; }
      }
    }
  }
  function toId(id) { return /^\d+$/.test(String(id)) ? Number(id) : id; }
  async function onLocalChange(event) {
    if (suppress || !client) return;
    try {
      const user = await currentUser(); if (!user) return;
      const { store, action, data } = event.detail || {}; if (!stores.includes(store)) return;
      if (action === "delete" && data?.id != null) markTomb(user.id, store, data.id);
      if (action === "upsert" && data?.id != null) clearTomb(user.id, store, data.id);
      clearTimeout(debounce); debounce = setTimeout(() => { if (navigator.onLine) syncNow().catch(e => message(`Sincronización pendiente: ${e.message}`, true)); }, 900);
    } catch (e) { message(`Sincronización pendiente: ${e.message}`, true); }
  }
  function init() {
    if (!$('sfAuthPanel')) return;
    const setAuthAction = action => {
      $('sfAuthAction').value = action;
      $('sfTabSignin').classList.toggle('active', action === 'signin');
      $('sfTabSignup').classList.toggle('active', action === 'signup');
      $('sfTabSignin').setAttribute('aria-pressed', String(action === 'signin'));
      $('sfTabSignup').setAttribute('aria-pressed', String(action === 'signup'));
      $('sfAuthSubmit').innerHTML = action === 'signup'
        ? 'Crear mi cuenta <span aria-hidden="true">→</span>'
        : 'Entrar a mi cuenta <span aria-hidden="true">→</span>';
      $('sfPassword').autocomplete = action === 'signup' ? 'new-password' : 'current-password';
    };
    $('sfTabSignin').addEventListener('click', () => setAuthAction('signin'));
    $('sfTabSignup').addEventListener('click', () => setAuthAction('signup'));
    $('sfAuthForm').addEventListener('submit', async e => {
      e.preventDefault(); if (!configured()) return message('Configura la URL y la clave pública en js/supabase-config.js.', true);
      const email = $('sfEmail').value.trim().toLowerCase(), password = $('sfPassword').value, action = $('sfAuthAction').value;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return message('Escribe un correo válido.', true);
      if (password.length < 8 || password.length > 128) return message('La contraseña debe tener entre 8 y 128 caracteres.', true);
      $('sfAuthSubmit').disabled = true;
      try {
        const result = action === 'signup' ? await client.auth.signUp({ email, password }) : await client.auth.signInWithPassword({ email, password });
        if (result.error) throw result.error;
        message(action === 'signup' ? 'Cuenta creada. Si está activada la confirmación, revisa tu correo. Después inicia sesión.' : 'Sesión iniciada. Sincronizando…');
        await renderSession();
      } catch (err) { message(err.message || 'No se pudo autenticar.', true); }
      finally { $('sfAuthSubmit').disabled = false; }
    });
    $('sfReset').addEventListener('click', async () => { if (!configured()) return message('Configura Supabase primero.', true); const email = $('sfEmail').value.trim(); if (!email) return message('Escribe tu correo para recuperar la contraseña.', true); const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: location.href }); message(error ? error.message : 'Revisa tu correo para restablecer la contraseña.', !!error); });
    $('sfSignOut').addEventListener('click', async () => { const { error } = await client.auth.signOut(); message(error ? error.message : 'Sesión cerrada.', !!error); await renderSession(); });
    $('sfSyncNow').addEventListener('click', async () => {
      const button = $('sfSyncNow');
      if (button) { button.disabled = true; button.textContent = "Sincronizando…"; }
      try { await syncNow(); }
      catch (e) { console.error("STUDYFLOW sync error:", e); message(`No se pudo sincronizar: ${e.message || e}`, true); }
      finally { if (button) { button.textContent = "Sincronizar ahora"; button.disabled = false; } }
    });
    window.addEventListener('studyflow:local-change', onLocalChange);
    const syncWhenAvailable = () => {
      if (client && navigator.onLine) syncNow().catch(e => message(`Sincronización pendiente: ${e.message}`, true));
    };
    window.addEventListener('online', syncWhenAvailable);
    window.addEventListener('pageshow', syncWhenAvailable);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncWhenAvailable();
    });
    window.addEventListener('focus', syncWhenAvailable);
    if (configured()) {
      client = window.supabase.createClient(window.STUDYFLOW_SUPABASE_URL, window.STUDYFLOW_SUPABASE_ANON_KEY);
      client.auth.onAuthStateChange(() => setTimeout(renderSession, 0));
      // Espera a que IndexedDB esté lista antes de intentar recuperar/subir datos.
      (async () => {
        try {
          if (window.StudyFlowDB?.openDatabase) await window.StudyFlowDB.openDatabase();
          await renderSession();
        } catch (error) {
          message(`No se pudo iniciar el almacenamiento local: ${error.message || error}`, true);
        }
      })();
    } else {
      const app = $("studyflowApp"); if (app) app.hidden = true;
      message('Falta configurar la URL y la clave publicable en js/supabase-config.js.', true);
    }
  }
  document.addEventListener('DOMContentLoaded', init);
})();
