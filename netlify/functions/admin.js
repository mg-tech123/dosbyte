const API = "https://api.netlify.com/api/v1";
const { getStore } = require("@netlify/blobs");

let _formIds = null;

async function getFormIds(siteId, token) {
  if (_formIds) return _formIds;
  const res = await fetch(`${API}/sites/${siteId}/forms`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error("No se pudieron obtener los formularios");
  const forms = await res.json();
  _formIds = {
    contacto: forms.find((f) => f.name === "contacto")?.id || null,
    responded: forms.find((f) => f.name === "responded-log")?.id || null,
  };
  return _formIds;
}

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers };
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const SITE_ID = process.env.SITE_ID;

  let params;
  try {
    params = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "JSON inválido" }) };
  }

  /* ---- GET DOLAR (público, sin auth ni env vars) ---- */
  if (params.action === "get-dolar") {
    try {
      const store = getStore({ name: "config", siteID: SITE_ID, token: process.env.NETLIFY_API_TOKEN || "" });
      const val = await store.get("dolar-rate", { type: "text" });
      const rate = val ? parseFloat(val) : null;
      return { statusCode: 200, headers, body: JSON.stringify({ rate }) };
    } catch {
      return { statusCode: 200, headers, body: JSON.stringify({ rate: null }) };
    }
  }

  const TOKEN = process.env.NETLIFY_API_TOKEN;
  const PASSWORD = process.env.ADMIN_PASSWORD;

  if (!TOKEN || !PASSWORD) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Faltan variables de entorno (NETLIFY_API_TOKEN, ADMIN_PASSWORD)" }),
    };
  }

  if (params.pw !== PASSWORD) {
    return { statusCode: 401, headers, body: JSON.stringify({ error: "No autorizado" }) };
  }

  const auth = { Authorization: `Bearer ${TOKEN}` };

  try {
    const formIds = await getFormIds(SITE_ID, TOKEN);

    /* ---- LIST ---- */
    if (params.action === "list") {
      if (!formIds.contacto) {
        return { statusCode: 200, headers, body: JSON.stringify([]) };
      }

      const subsRes = await fetch(`${API}/forms/${formIds.contacto}/submissions?per_page=100`, { headers: auth });
      if (!subsRes.ok) throw new Error("Error al leer submissions");
      const submissions = await subsRes.json();

      let respondedIds = [];
      if (formIds.responded) {
        const rr = await fetch(`${API}/forms/${formIds.responded}/submissions?per_page=100`, { headers: auth });
        if (rr.ok) {
          const rs = await rr.json();
          respondedIds = rs.map((s) => s.data?.submission_id).filter(Boolean);
        }
      }

      const result = submissions.map((s) => ({
        id: s.id,
        created_at: s.created_at,
        nombre: s.data?.nombre || "",
        negocio: s.data?.negocio || "",
        contacto: s.data?.contacto || "",
        mensaje: s.data?.mensaje || "",
        responded: respondedIds.includes(s.id),
      }));

      return { statusCode: 200, headers, body: JSON.stringify(result) };
    }

    /* ---- TOGGLE RESPONDED ---- */
    if (params.action === "respond") {
      if (!params.id) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Falta id" }) };
      }

      let isResponded = false;
      let entryId = null;

      if (formIds.responded) {
        const rr = await fetch(`${API}/forms/${formIds.responded}/submissions?per_page=100`, { headers: auth });
        if (rr.ok) {
          const rs = await rr.json();
          const entry = rs.find((s) => s.data?.submission_id === params.id);
          if (entry) {
            isResponded = true;
            entryId = entry.id;
          }
        }
      }

      if (isResponded) {
        await fetch(`${API}/submissions/${entryId}`, { method: "DELETE", headers: auth });
      } else {
        const siteUrl = process.env.URL || "https://dosbyte.netlify.app";
        await fetch(siteUrl + "/admin.html", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `form-name=responded-log&submission_id=${encodeURIComponent(params.id)}`,
          redirect: "manual",
        });
      }

      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, responded: !isResponded }) };
    }

    /* ---- DELETE ---- */
    if (params.action === "delete") {
      if (!params.id) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Falta id" }) };
      }

      await fetch(`${API}/submissions/${params.id}`, { method: "DELETE", headers: auth });

      if (formIds.responded) {
        const rr = await fetch(`${API}/forms/${formIds.responded}/submissions?per_page=100`, { headers: auth });
        if (rr.ok) {
          const rs = await rr.json();
          const entry = rs.find((s) => s.data?.submission_id === params.id);
          if (entry) {
            await fetch(`${API}/submissions/${entry.id}`, { method: "DELETE", headers: auth });
          }
        }
      }

      return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
    }

    /* ---- SET DOLAR (requiere auth) ---- */
    if (params.action === "set-dolar") {
      const rate = parseFloat(params.rate);
      if (!rate || rate <= 0) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Valor de dólar inválido" }) };
      }
      const store = getStore({ name: "config", siteID: SITE_ID, token: TOKEN });
      await store.set("dolar-rate", String(rate));
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, rate }) };
    }

    return { statusCode: 400, headers, body: JSON.stringify({ error: "Acción desconocida" }) };
  } catch (err) {
    _formIds = null;
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
