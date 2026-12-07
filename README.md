# jv-intake

Jacked Vegans client questionnaire — redesign of the GHL survey `RnCvAP2G5GpCx36QSneQ`
(info.jackedvegan.com/jacked-vegan-client-questionnaire). Target URL: https://intake.jackedvegans.com

- `questions.json` — every question, option, placeholder and required flag, verbatim from the GHL survey, with the GHL field id each answer writes to.
- `template.html` + `python3 build.py` → `index.html`. Edit questions in questions.json only with Julian's OK.
- `thanks/` — thank-you page (copy verbatim from info.jackedvegan.com/thank-you).
- `worker/` — Cloudflare Worker `jv-intake` (https://jv-intake.julianhierro.workers.dev). Upserts the contact into GHL
  with the same standard + custom fields, tags `client questionnaire submitted`, adds a Q&A note, and emails the Q&A to the NOTIFY_EMAILS secret (comma-separated).
  Secret `GHL_API_KEY`. Deploy: `cd worker && npx wrangler deploy`.
