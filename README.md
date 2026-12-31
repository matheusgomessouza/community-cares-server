# community-cares-server
Community Cares server
**👨‍💻 Tecnologias / Technologies**

Esse projeto foi desenvolvido com as seguintes tecnologias / This project was developed with the following technologies:
- [Node.js](https://nodejs.org/)
- [TypeScript](https://www.typescriptlang.org/)
- [ExpressJS](https://expressjs.com/)
- [Prisma ORM](https://www.prisma.io/)
- [Vitest](https://vitest.dev/)
- [Husky](https://typicode.github.io/husky/)
- [Axios](https://axios-http.com/)
- [Docker](https://www.docker.com/)
- [Docker Compose](https://docs.docker.com/compose/)
- [Swagger](https://swagger.io/)

-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

**✨ Funcionalidades / Features**

- API REST para gerenciar pontos de doação de alimentos (CRUD) / REST API to manage giveaway food locations (CRUD)
- Persistência de dados com Prisma / Data persistence with Prisma
- Endpoint de health-check / Health-check endpoint
- Integração com HTTP client (Axios) / HTTP client integration (Axios)
- Testes unitários com Vitest / Unit testing with Vitest
- Hooks de Git com Husky / Git hooks with Husky
- Configuração por variáveis de ambiente (.env) / Environment-based configuration (.env)
- Opcional: execução em contêiner com Docker / Optional: containerized run with Docker

-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

**💻 Projeto / Project**

Community Cares is an app that helps people find free giveaway food locations to help people in need 🧡

-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

**🚀 Como executar / How to run**

Pré-requisitos / Prerequisites:
- Node.js e npm instalados OU Docker e Docker Compose / Node.js and npm installed OR Docker and Docker Compose
- Arquivo .env com as variáveis necessárias (por exemplo: DATABASE_URL, PORT) / .env file with required variables (e.g., DATABASE_URL, PORT)

Exemplo de .env / .env example (ajuste conforme seu banco) / adjust to your database:
- SQLite: DATABASE_URL="file:./dev.db"
- PostgreSQL: DATABASE_URL="postgresql://user:password@localhost:5432/community_cares?schema=public"

Execução local / Local run:
- Clone o repositório / Clone the repository
- Instale as dependências com `npm i` / Install dependencies with `npm i`
- Gere o cliente do Prisma com `npx prisma generate` / Generate Prisma client with `npx prisma generate`
- Rode as migrações com `npx prisma migrate dev --name init` / Run migrations with `npx prisma migrate dev --name init`
- Inicie o servidor com `npm run start:dev` / Start the server with `npm run start:dev`

Testes / Tests:
- Execute `npx vitest` ou `npm test` / Run `npx vitest` or `npm test`

**🔐 Redefinição de senha / Password reset**

Endpoints:
- `POST /admin-users/password-reset/request` with `{ email }`
- `POST /admin-users/password-reset/validate` with `{ token }`
- `POST /admin-users/password-reset/confirm` with `{ token, password }`

Variáveis / Variables:
- `ADMIN_FRONTEND_URL`: base URL of the admin frontend. Production requires it. The reset link uses it, and CORS allows its origin without credentials. Only `FRONTEND_ORIGIN` gets credentials, because the refresh cookie uses `SameSite=None`.
- `PASSWORD_RESET_TOKEN_TTL_MINUTES`: token lifetime in minutes. Default is 30.

Transporte de e-mail / Mail transport:
- The SMTP transport is Nodemailer and it lives in `api/lib/nodemailer-transport.ts`.
- Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` to send real email.
- In production, `bootstrap.ts` reads `SMTP_PASS` from the GCP secret `ccs-SMTP_PASS` when `SMTP_USER` is set. Keep the other `SMTP_*` variables on Render. Create the secret before you set `SMTP_USER`, or `npm run migrate` and the boot stop.
- `SMTP_PORT` defaults to `587`. `SMTP_SECURE` defaults to `true` only when the port is `465` or `2465`.
- Render free web services cannot send traffic on ports `25`, `465` or `587`. With Resend, use `SMTP_PORT=2465`.
- Without `SMTP_HOST`, development writes the reset link to the server console. Production refuses to start without `SMTP_HOST` and `SMTP_FROM`.
- The raw token is never stored. The database stores only its SHA-256 hash.
- The token expires after the configured lifetime and can be used once.

-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

**🤖 Assistente / Assistant**

- `POST /assistant/messages` with `{ question, locale }` answers a question about Community Cares. The server tries the Groq models first, then OpenRouter.
- `ASSISTANT_ENABLED`: only the exact value `true` turns the route on. Any other value gives 503.
- `ASSISTANT_GROQ_MODELS`: Groq model ids, separated by commas.
- `ASSISTANT_OPENROUTER_MODELS`: OpenRouter model ids, separated by commas. The server uses the first 3. When the assistant is on, the server refuses to start with an id that does not end in `:free`.
- `ASSISTANT_APP_DAILY_LIMIT`: questions per UTC day for all users. Default is 45.
- In production, `bootstrap.ts` reads `GROQ_API_KEY` and `OPENROUTER_API_KEY` from the GCP secrets `ccs-GROQ_API_KEY` and `ccs-OPENROUTER_API_KEY`. It reads each one only when `ASSISTANT_ENABLED` is `true` and the models variable of that provider is set. Create the secret before you set the variables, or `npm run migrate` and the boot stop.

-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

**🧭 Rotas / Routes**

- `POST /routes` with `{ origin: { latitude, longitude }, locationId, mode, locale }` returns 1 route from the person to a published place. `mode` is `walk`, `drive` or `transit`.
- The server asks the Google Routes API (`computeRoutes`) with no live traffic, so each call bills as Compute Routes Essentials. The field mask asks only for the duration, the distance, the encoded polyline and, for transit, the steps.
- The server keeps no route and logs no coordinates.
- Limits: 30 requests a minute for 1 address, 30 routes an hour for 1 user (in memory), and a GCP quota of 300 `computeRoutes` calls a day in the project `utopian-hearth-318917`. A call waits at most 8 s for Google.
- `ROUTES_ENABLED`: only the exact value `true` turns the route on. Any other value gives 503.
- In production, `bootstrap.ts` reads `GOOGLE_ROUTES_API_KEY` from the GCP secret `ccs-GOOGLE_ROUTES_API_KEY` when `ROUTES_ENABLED` is `true`. The key accepts only `routes.googleapis.com`. Create the secret and grant `ccs-render` access before you set the variable, or `npm run migrate` and the boot stop.

-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

**🐳 Execução com Docker / Run with Docker**

- Certifique-se de ter Docker e Docker Compose instalados / Ensure Docker and Docker Compose are installed
- Configure o .env (especialmente DATABASE_URL apontando para o serviço do banco no Compose) / Configure .env (especially DATABASE_URL pointing to the DB service in Compose)
- Suba os serviços com `docker compose up -d` (se houver docker-compose.yml) / Bring services up with `docker compose up -d` (if docker-compose.yml is present)
- Alternativa sem Compose: `docker build -t community-cares-server .` e `docker run -p 3333:3333 --env-file .env community-cares-server` / Alternative without Compose: `docker build -t community-cares-server .` and `docker run -p 3333:3333 --env-file .env community-cares-server`
- Guia de configuração Docker (artigo) / Docker config guide (article): https://matheus-docs.notion.site/Leveraging-Docker-VS-Code-Dev-Containers-during-local-development-8b43483454574dceb23f0b0dba0505fc

-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

**🧑🏾‍💻 Autor / Author**

Matheus Gomes de Souza  
LinkedIn: https://www.linkedin.com/in/matheus-gomes-de-souza/  
E-mail: matheusg_souza@outlook.com
