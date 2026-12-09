# Czat zespołów

Anonimowy czat do gry ze znajomymi (5–20 osób). Każdy loguje się hasłem od admina i pisze jako „Zespół N”.

- Strona: GitHub Pages (`.github/workflows/pages.yml`)
- Baza: Supabase (`supabase/schema.sql`)

## Uruchomienie bazy
1. Supabase → Authentication → Sign In / Providers → włącz **Allow anonymous sign-ins**.
2. SQL Editor → wklej `supabase/schema.sql`, na dole zamień `ZMIEN_MNIE` na swoje hasło admina (tylko tam, nie w repo) → Run.

## Strona
Settings → Pages → Source: **GitHub Actions**. Po pushu na `main` strona będzie pod `https://<user>.github.io/chat/`.
