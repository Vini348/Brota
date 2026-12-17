# 🌱 Brota — finanças que florescem

Controle financeiro pessoal em formato de dashboard, com **login**, **banco de dados**, recuperação de senha e backups.
Painel 70/30, metas (SMART), reserva de emergência, cartão de crédito, renda e investimentos, hábitos, faxina financeira, calendário 2027, Roda da vida, presentes, estudos, cultura e balanço do ano.

## Stack

| Camada | Tecnologia |
|---|---|
| Servidor | Node.js 22+ · Express 5 |
| Banco | **Turso** (SQLite na nuvem, via `@libsql/client`) ou arquivo SQLite local; consultas parametrizadas |
| Login | e-mail + senha (bcrypt, custo 12) · JWT em cookie `HttpOnly` + `SameSite=Strict`, **com sessão registrada no banco** (logout e troca de senha revogam de verdade) |
| E-mail | `nodemailer` (SMTP opcional) para recuperação de senha |
| Front-end | HTML/CSS/JS puro em `public/`, fonte hospedada localmente (nenhuma requisição a terceiros) |
| Testes | `node:test` + `jsdom` (32 testes) |

## Rodando localmente

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
npm run gen-secret          # cole a linha JWT_SECRET=... dentro do .env
npm start                   # http://localhost:3000
npm test
```
Sem SMTP em desenvolvimento, o link de "Esqueci minha senha" aparece no console do servidor.

## Checklist para o teste público

1. Crie um banco no **Turso** (gratuito) e hospede em um serviço com **Node 22+** servido por **HTTPS** (`render.yaml` e `Dockerfile` prontos; ver *Deploy*).
2. Defina no painel do host: `JWT_SECRET` (o Render gera sozinho), `NODE_ENV=production`, `TRUST_PROXY=1`, `APP_URL` (endereço público, sem barra no fim) e `CONTACT_EMAIL`.
3. Configure SMTP (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`) para a recuperação de senha. Sem isso o link fica escondido em produção.
4. Use `MAX_USERS` (ex.: 50) para limitar o teste e `ALLOW_REGISTRATION=false` quando quiser fechar.
5. Faça um teste real: criar conta → salvar dados → sair → entrar → recuperar senha → excluir conta.
6. No Turso, confira a política de backup do seu plano. No modo arquivo local, copie os backups para fora do servidor.
7. Leia e adapte a política de privacidade (`src/privacidade.html`). É um modelo, não parecer jurídico.
8. Confirme que o nome **Brota** está livre (INPI e redes) e que você pode usar o conteúdo do planner de origem.

## Segurança e secrets

- **Nada secreto está no código.** Tudo vem de variáveis de ambiente (`src/config.js`). O `.env` real é ignorado pelo Git e pelo Docker (`.gitignore`, `.dockerignore`).
- O servidor **não inicia** sem `JWT_SECRET` de 32+ caracteres. Com SMTP, exige `APP_URL` (o link de recuperação nunca usa o cabeçalho `Host`).
- Senhas: bcrypt. Recuperação: token aleatório de 256 bits, guardado só como hash SHA-256, validade de 30 min, uso único; derruba todas as sessões.
- Cookie `HttpOnly`, `Secure` em produção, `SameSite=Strict`. Escritas exigem o cabeçalho `X-Brota` (anti-CSRF).
- CSP restrita (`script-src 'self'`, sem hosts externos), HSTS e demais cabeçalhos via `helmet`. `style-src` permite `'unsafe-inline'` porque a interface usa atributos `style` para gráficos.
- Limites de tentativas em login, cadastro, recuperação, troca de senha e exclusão. Mensagens iguais para e-mail existente e inexistente.
- `.npmrc` desliga scripts de instalação (nenhuma dependência precisa deles).
- Se o `JWT_SECRET` vazar: gere outro e troque. Todos precisam entrar de novo. Senhas seguem protegidas.

## Variáveis de ambiente

Veja `.env.example` (comentado). Principais: `JWT_SECRET` (obrigatória), `DB_PATH`, `BACKUP_*`, `TRUST_PROXY`, `COOKIE_SECURE`, `ALLOW_REGISTRATION`, `MAX_USERS`, `AUTH_RATE_MAX`, `CONTACT_EMAIL`, `APP_URL`, `SMTP_*`, `MAIL_FROM`, `ALLOW_INDEXING`.

## Estrutura

```
brota/
├── .env.example  .gitignore  .dockerignore  .npmrc  Dockerfile  docker-compose.yml  render.yaml
├── .github/workflows/ci.yml      # testes + npm audit a cada push
├── scripts/gen-secret.js
├── src/  config.js db.js app.js mail.js backup.js server.js privacidade.html
├── public/  index.html app.css app.js favicon.svg fonts/
└── test/  api.test.js ui.test.js
```

## API

Escritas exigem `X-Brota: 1`.

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/config` | Se há cadastro aberto e recuperação de senha |
| POST | `/api/auth/register` | Cria conta (`accept: true` = política de privacidade) |
| POST | `/api/auth/login` · `/logout` | Entra / sai (revoga a sessão) |
| POST | `/api/auth/password` | Troca a senha (derruba os outros dispositivos) |
| POST | `/api/auth/forgot` · `/reset` | Pede o link / define nova senha com o token |
| GET | `/api/me` | Usuário logado |
| GET / PUT | `/api/data` | Lê / salva o planner (`409` se a versão estiver velha) |
| DELETE | `/api/account` | Exclui conta e dados (exige senha) |
| GET | `/healthz` · `/privacidade` | Saúde · política de privacidade |

## Deploy

*Render (gratuito + Turso):* crie o banco no Turso, conecte o repositório no Render, use o `render.yaml` (Blueprint) e preencha as variáveis marcadas com `sync: false`.
*Docker:* `docker build -t brota .` e `docker run -d -p 3000:3000 -v brota-data:/app/data --env-file .env -e NODE_ENV=production -e TRUST_PROXY=1 brota`. Ou `docker compose up -d`.
> Os arquivos de deploy (`render.yaml`, `Dockerfile`, `docker-compose.yml`) não puderam ser executados no ambiente em que o projeto foi criado. Faça o primeiro deploy com atenção aos logs.

## Banco de dados

- **Com `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`:** os dados ficam no Turso (nuvem), sobrevivem a reinícios e a deploys e permitem usar o Render gratuito. Backups e restauração são feitos pelo painel do Turso. Se a conexão `libsql://` falhar, troque o início da URL por `https://`.
- **Sem essas variáveis:** usa o arquivo `DB_PATH` (desenvolvimento, testes ou servidor com disco próprio).

## Backups (somente modo arquivo local)

O servidor faz uma cópia consistente do banco a cada 24 h (`BACKUP_INTERVAL_HOURS`) em `BACKUP_DIR`, guarda as últimas 7 (`BACKUP_KEEP`) e restringe a permissão (600). **Isso fica no mesmo disco**: copie para outro lugar periodicamente (ex.: `scp`, `rclone`, armazenamento do provedor). Para restaurar, pare o servidor e substitua `DB_PATH` por uma cópia.

## Limitações conhecidas

- Dados do planner ficam como **um documento JSON por usuário** (simples e rápido de evoluir). Para relatórios entre usuários ou consultas por mês, migre para tabelas normalizadas.
- Sem verificação de e-mail no cadastro e sem 2FA.
- Duas abas editando ao mesmo tempo: a segunda recebe aviso de conflito e precisa recarregar.
- Calendário: datas de Imposto de Renda e Copom não estão incluídas (confirmar nos sites oficiais).
- A interface não foi validada em navegador real durante o desenvolvimento (somente jsdom e checagens estáticas da CSP). Teste em Chrome/Firefox/Safari e no celular.
