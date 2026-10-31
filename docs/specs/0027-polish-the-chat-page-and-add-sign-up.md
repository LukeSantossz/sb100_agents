# SPEC: feat(web): polish the chat page and let a visitor create an account

## Problem

The page from spec 0026 still talks like a developer tool. Errors name Ollama, Qdrant and
status codes and offer nothing to do next. The wait shows no elapsed time and cannot be
stopped. The sidebar shows a session id the reader has no use for and leaves a gap where
nothing is. The composer's text and button sit on different lines and in a different
column from the conversation. "Pontuação de alucinação 0,12" means nothing to a farmer.
And a visitor without an account is told to call `POST /auth/register`.

## Design Decision

The same features and the same API contract, with the copy, layout and states reworked
after a usability audit, plus an account form that calls the existing
`POST /auth/register`. This reverses one exclusion of spec 0026 ("Creating an account
from the page") and replaces its agent head.

- **Sign-in screen.**
  - The heading is "Entrar". The lead reads "Respostas sobre calagem e adubação, do
    Boletim 100 do IAC.". The card frame is dropped, so the form sits on the page.
  - The `POST /auth/register` hint is replaced by "Não tem conta? Criar conta".
- **Account form.**
  - "Criar conta" switches the same screen to a "Criar conta" form with "Usuário",
    "Senha" and a "Criar conta" button. Under the password a hint reads "Pelo menos 8
    caracteres.". "Já tem conta? Entrar" switches back.
  - The page checks the API's own rules before sending: a username of 1 to 50 letters,
    digits, `-` or `_`, and a password of 8 to 128 characters. A field that fails gets
    its message beside it, and nothing is sent.
  - On `201` the page signs in with the same credentials and opens the chat.
  - A `400` reads "Esse usuário já existe. Escolha outro nome.". A `429` reads "Muitas
    contas criadas a partir desta rede. Tente de novo em uma hora.". A `422` gets the
    message about the field rules.
- **Brand in the page.** The logo `<img>` becomes the mark (`smartb100-mark.svg`) beside
  a wordmark set in the page font, "Smart**B100**", with "B100" in Leaf green. The
  wordmark is HTML text, so its accessible name is "SmartB100". The brand files in
  `docs/brand/` are not touched here.
- **Sidebar.**
  - Top: the brand, then "Nova conversa".
  - Bottom, as one footer: the profile as a `<details>` whose summary shows the name and
    the expertise. Opening it shows "Nome", "Nível de conhecimento" and "Conta:
    <username>". Beside it sits "Sair".
  - The session id, its copy button, the "Perfil" and "Sessão" headings, and "Conectado
    como ..." are removed. The session id has no use for the reader. The history list
    that would give it one is a later spec.
  - The desktop top bar, which held only the tagline, is removed. Below 48rem the top
    bar stays, with "Menu" and the brand.
- **Empty conversation.**
  - The agent sits above the heading "O que você quer saber?" and the line "Respostas
    do Boletim 100 do IAC sobre calagem e adubação.".
  - Below them sit three example questions as buttons: "Como calcular a dose de
    calcário?", "Quanto de fósforo usar no milho?" and "O que é saturação por bases?".
    A click puts the text in the composer and focuses it. It does not send.
- **Answers.**
  - The answer card frame is dropped: the agent and the Markdown sit on the page.
  - Under the answer, the score line reads "Risco de erro: **baixo** (pontuação
    0,12)". The band words become "baixo", "moderado" and "alto", still coloured and
    always written out.
  - "Risco de erro" is the plain reading of the hallucination score: the chance that the
    answer says something the Boletim does not support. The number stays, in brackets,
    for readers who compare answers.
- **Waiting.**
  - In place of the old line, the pending answer reads "Consultando o Boletim 100", then
    the time since sending, then a "Cancelar" button.
  - The time reads "8 s", then "1 min 12 s" from one minute on, and updates once a
    second. Only the fixed text is a live region, so a screen reader is not interrupted
    every second.
  - "Cancelar" aborts the request in the browser. The question stays in the
    conversation with "Você cancelou esta pergunta." and "Tentar de novo".
  - The server may still finish and record a cancelled question, as it may after a
    timeout. That is the duplicate risk of #99, already stated for timeouts. Nothing
    here retries on its own.
- **Errors.**
  - A failed question shows "Não foi possível responder agora." followed by one
    plain cause, and one action.
  - The causes:
    - The API cannot be reached: "Não foi possível conectar ao servidor.".
    - A 503: "O serviço está iniciando. Tente de novo em alguns instantes.".
    - A 504 or the page's own timeout: "A resposta demorou mais que o limite. O
      servidor ainda pode terminar e registrar esta pergunta, então enviar de novo pode
      repeti-la.".
    - A 429: "Muitas perguntas seguidas. Aguarde alguns segundos.".
    - Any other 5xx: "O servidor encontrou um problema.".
    - Any other 4xx: "O servidor recusou esta pergunta.".
  - No message names Ollama, Qdrant, a status code or a gateway.
  - The action is "Tentar de novo", which sends the same question once more, at the
    user's click. The exception is a rejected 4xx: its action is "Editar pergunta",
    which puts the question back in the composer and focuses it.
  - The page-settings error and the sign-in errors follow the same rule: no
    backend names.
- **Composer.**
  - The conversation, the empty state and the composer share one column of
    `--column: 45rem`. Their edges line up.
  - Inside its frame the composer has the same 0.5rem inset on every side. The text's
    line box is as tall as the button, so a one-line question and "Enviar" share an
    axis. As the text wraps, the field grows up to eight lines and then scrolls, and the
    button stays at the bottom right.
  - The field uses 16 px text, so a phone does not zoom in on focus.
  - The frame shows the focus ring. The disabled "Enviar" is neutral grey with legible
    text.
- **The agent.**
  - The 3D-styled head is replaced by a flat one: a pale green disc (`#D7ECDD`) with two
    dark capsule eyes and a two-leaf sprout. There are no gradients and no blur filter.
  - It has five states, still set only by the request flow and the composer:
    - `idle`: an empty conversation with an empty composer.
    - `attentive`: the empty conversation while the composer holds text.
    - `processing`: while `POST /chat` is in flight.
    - `done`: on an answered turn.
    - `error`: on a failed or cancelled turn.
  - Each state has its own eye shape, so no state depends on colour alone. In `error`
    the body turns grey and the sprout droops.
  - Only `processing` moves: the eyes glance side to side, in CSS transforms. Reduced
    motion stops it, as before.
- **Targets and focus.** Every control, including "Copiar", "Cancelar", "Sair" and the
  examples, is at least 2.75rem tall. Focus stays visible on all of them.
- **`index.html`** gains `<meta name="theme-color" content="#F5F6F3">`.

## Alternatives Considered

- **Keep the 3D head.** Its gradients and blur glow read as decoration rather than
  state. At 40 px its four states differed only in eye opacity and scale. The Developer
  chose the flat C3 "Broto claro" variant from five mocked options.
- **An animation runtime (Rive, Lottie) for the agent.**
  - Rive adds about 222 kB brotli of runtime, and its editor's export is a paid
    feature.
  - Lottie needs After Effects to author.
  - Five static poses and one CSS loop say the same thing at 40 px.
- **Hide the score number and show only the band.** Simpler for a farmer, but an
  agronomist comparing answers loses the one figure the API gives. Keeping it in
  brackets after the band costs one short phrase.
- **Ask for access through an administrator instead of a form.** It needs no new code,
  but the API already lets anyone register (rate-limited to three per hour per IP). Not
  offering it on the page only sends the visitor to `curl`. The Developer chose the
  form.
- **A states list with "searching" and "writing".** As in spec 0026, these need
  streaming (#132). With one JSON body at the end, they would be timers pretending to
  be progress.
- **Retry automatically after a 503.** `/chat` records each turn, so an automatic resend
  can answer and store a question twice (#99). The user clicks to resend.

## Scope

- Includes:
  - `web/src/App.tsx`, `web/src/api.ts`, `web/src/score.ts`, `web/src/AgentHead.tsx`,
    `web/src/styles.css`: everything above.
  - `web/index.html`: `theme-color`.
  - `web/src/*.test.ts(x)`: the tests below, and the existing ones moved to the new
    copy.
  - `README.md`: the line saying the page cannot create an account.
- Does NOT include:
  - Any change to `api/`, `agent/`, `database/` or the `/chat`, `/auth` or `/config`
    contracts.
  - The brand files in `docs/brand/`: the refined mark, the sans wordmark as outlines,
    and the 16 px favicon belong to their own spec.
  - The conversation history and the list of past conversations.
  - Streaming and the states that need it (#132), source citations (#123), feedback
    (#131), and telling a measured score from an unmeasured `0.5` (#249).
  - Password confirmation, password reset, e-mail, or any account field the API does
    not have.
  - A dark theme.

## Acceptance Criteria

Web, in `web/src/`, with Vitest. The tests of specs 0025 and 0026 keep passing, moved to
the new copy where the copy changed. Tests that covered the removed session id are
removed along with it.

- `sign_up_creates_the_account_and_signs_in`: "Criar conta" shows the account form.
  Submitting it sends `POST /api/auth/register` with a JSON body holding `username` and
  `password`, then `POST /api/auth/token`, and the composer appears.
- `sign_up_checks_the_fields_first`: a username with a space, or a password of 7
  characters, shows its message and sends no request.
- `sign_up_explains_a_taken_name`: a `400` shows "Esse usuário já existe", and the
  form stays.
- `sign_up_and_sign_in_switch`: "Já tem conta? Entrar" returns to the sign-in form.
- `errors_name_no_backend`: for an unreachable API, a 503, a 504, a timeout, a 429, a
  500 and a 422, the message starts with "Não foi possível responder agora." and
  contains none of "Ollama", "Qdrant", "gateway", "API" or a three-digit code.
- `retry_sends_the_same_question_once`: after a 503, "Tentar de novo" sends exactly one
  more `/chat` call with the same question, and the answer replaces the error.
- `a_rejected_question_goes_back_to_the_composer`: after a 422, "Editar pergunta" puts
  the question in an emptied composer and focuses it. It sends nothing.
- `waiting_shows_the_elapsed_time`: while a question is pending, the status reads
  "Consultando o Boletim 100". The elapsed time moves from "0 s" past "1 min".
- `cancel_stops_the_wait`: "Cancelar" aborts the request's signal and shows "Você
  cancelou esta pergunta." with "Tentar de novo". No second `/chat` call follows.
- `examples_fill_the_composer`: a click on an example puts its text in the composer and
  focuses it. No `/chat` call is made.
- `the_agent_head_follows_the_request`: the head reports `idle` on an empty conversation,
  then `attentive` once the composer holds text. It reports `processing` while the
  request is pending, `done` on the answer, and `error` on a failure and on a cancel.
- `the_score_reads_as_risk_of_error`: a score of 0.1 at threshold 0.5 shows "Risco de
  erro", "baixo" and "0,10". A score of 0.9 shows "alto".
- `the_profile_lives_in_the_footer`: the profile summary shows the name and the
  expertise. Opening it shows "Nome", "Nível de conhecimento" and the account's
  username. No session id is shown.
- `the_brand_is_text`: once signed in, the sidebar's brand has the accessible name
  "SmartB100" and holds no `<img>` with that alt.
- `the_composer_shares_the_column` (styles): `.conversation`, `.empty` and `.composer`
  take their width from `var(--column)`, and the composer's field is at least 1rem.
- `motion_stops_when_reduced` (from spec 0026): it keeps passing for the new head.
- `index.html` declares `theme-color` `#F5F6F3`.

## Reproducibility

```sh
cd web
npm ci
npm test
npm run typecheck
npm run build
```

Node 22.12 or later, with the versions pinned in `web/package-lock.json`. The visual
check is the page from `npm run dev` against a running API (or a stub on `:8000`), at
1440, 820 and 390 px wide.

## Risks and Assumptions

- Self-service sign-up is wanted wherever the page is served. A deployment that wants
  closed registration must close it in the API, since the route is already public.
- "Risco de erro" is an honest plain reading of the hallucination score. If the score
  ever comes to mean something else, the label must change with it.
- The register-then-sign-in sequence spends one of the five sign-ins allowed every 15
  minutes per IP. A visitor who also mistyped their password several times can be told
  to wait.
- A cancel cannot stop work the server has already started. The message does not
  promise that it does.
