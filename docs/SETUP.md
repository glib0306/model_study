# MARS setup

## 1. Check the machine

```powershell
powershell -ExecutionPolicy Bypass -File scripts\check-hardware.ps1 -InstallDrive D
```

## 2. Database

Install MySQL (5.6.51 is tested), then run `scripts\create-database.sql` as root after you set a real password in it. The script also grants the `mars` user rights on `mars_restore_test`, the scratch database used by the backup recovery test.

## 3. JavaScript dependencies (once, at the repository root)

```powershell
npm install                   # or scripts\install-offline.ps1 on an offline machine
```

Node 12.22.12 and npm 6.14.16. There is one `node_modules` at the root. Do not run `npm install` inside `backend\` or `frontend\`: they have no dependencies of their own, and a second `node_modules` there would load a second copy of React.

## 4. Python workers

```powershell
py -3.7 -m venv ai-engine\.venv
ai-engine\.venv\Scripts\python.exe -m pip install -r ai-engine\requirements\mars-core.txt
#   offline: add --no-index --find-links <offline repo>\python
```

The backend looks for `ai-engine\.venv\Scripts\python.exe` by default. Set `MARS_PYTHON` in `backend\.env` to use another interpreter.

## 5. Backend

```powershell
copy backend\.env.example backend\.env   # set MARS_DB_PASSWORD, optionally MARS_STORAGE and MARS_PYTHON
npm run backend:migrate                  # applies backend\migrations\*.sql and syncs the role catalog
$env:MARS_ADMIN_PASSWORD = 'a strong password'
npm run backend:create-admin -- admin "MARS Administrator"
Remove-Item Env:MARS_ADMIN_PASSWORD
npm run backend:dev                      # http://127.0.0.1:4000/api/v1
```

MARS has no default account. `create-admin` is the only way to create the first super administrator.

On start the backend creates the storage folders (section 59 of the SRS) under `MARS_STORAGE`, default `<repo>\MARS_STORAGE`, and starts the job runner, the hardware monitor and any deployments that were running.

## 6. Frontend

```powershell
npm run frontend:dev          # development, http://127.0.0.1:3000
npm run frontend:build        # production build
npm run frontend:start        # serve the production build
```

The frontend proxies `/api/v1/*` to the backend, so the browser sees one origin. The WebSocket at `/api/v1/ws` is not proxied by Next.js; the pages poll the REST endpoints instead, so nothing extra is needed.

Run the build from a terminal whose current folder starts with an upper-case drive letter (`C:\...`). Some editor terminals report `c:\...`, which makes webpack print "multiple modules with names that only differ in casing" warnings.

## 7. Sample data

```powershell
ai-engine\.venv\Scripts\python.exe ai-engine\samples\make_sample_data.py <output folder>
```

It writes a small multilingual text-classification set (en, zh-CN, zh-TW, ko, ru) that you can import on the Datasets page to try training, evaluation and deployment end to end.

## 8. Tests

```powershell
npm run typecheck
npm test                                              # backend unit tests
$env:MARS_TEST_DB = 'mysql://root:password@127.0.0.1:3306'
npm test                                              # adds API tests (database mars_test) and the
                                                      # end-to-end pipeline test (database mars_e2e, real Python workers)
npm run test:python                                   # worker unit tests
```

The test databases are created and dropped by the tests. Never point `MARS_TEST_DB` at a server whose `mars_test` or `mars_e2e` database holds data you need.

## 9. Backups and restore

Backups are made and verified on the Backups page (Administration). The Recovery test button restores a verified backup into `mars_restore_test` and compares row counts; the live database is not touched.

To restore for real, stop the backend, then:

```powershell
npm run backend:restore-backup -- D:\MARS\storage\backups\mars-backup-12-....zip --database --files --yes
```

`--database` replaces the live database with the dump. `--files` copies archived storage files that are missing; add `--overwrite-files` to replace existing ones. Every archive entry is checked against the manifest before anything changes, and the script refuses to run while the backend still answers on its port.

## Security defaults

| Setting | Default | Requirement |
|---|---|---|
| Bind address | 127.0.0.1 for the backend, the frontend and every deployment | SEC-031, SEC-035 |
| Session | Random 256-bit token, stored as SHA-256, HttpOnly + SameSite=Strict cookie | SEC-003 |
| Idle / absolute timeout | 30 min / 12 h | SEC-003 |
| Failed logins | 5 in 15 min locks the username | SEC-005 |
| Passwords | bcrypt cost 12; 10+ chars, 3 character classes, must not contain the username | SEC-002 |
| Password change or reset | Ends the user's other sessions | SEC-004 |
| Writes | Must be `application/json`; file uploads are raw `application/octet-stream` with an `X-MARS-Upload: 1` header, which a cross-site form cannot send | |
| Workers | Separate Python process per job, isolated mode (`-I`), minimal environment, scratch folder | SEC-014, SEC-018 |
| Job events | Sent only to the job's owner and to holders of `monitoring.read` | |

Set `MARS_COOKIE_SECURE=true` once MARS is served over HTTPS on the LAN.
