# Despliegue paso a paso · MVP Matrícula Digital (Alternativa A)

Guía para tus cuentas del curso: AWS Academy Learner Lab (cuenta 182698096164), Azure `utec-posgrado-cc971200` / `rg-prg-arq-multinube` y GCP `utec-posgrado-01`. Tiempo aproximado: 1 a 1,5 horas la primera vez.

| Fase | Dónde | Se hace |
| --- | --- | --- |
| 1. Confirmar el plan de Azure Functions | Azure Cloud Shell | una vez |
| 2. Crear el repositorio y el Codespace | GitHub | una vez |
| 3. Iniciar sesión en las tres nubes | Codespace | cada sesión |
| 4. Bootstrap (estado remoto e identidades) | Codespace | una vez |
| 5. Secretos de AWS (Learner Lab) | Codespace | cada sesión del laboratorio |
| 6. Revisar `mvp.tfvars` y probar el plan en local | Codespace | una vez |
| 7. Desplegar con el pipeline | GitHub Actions | cada cambio |
| 8. Verificar y demostrar | Navegador / Actions | cada demo |
| 9. Destruir | GitHub Actions | al terminar |

---

## 1. Confirmar el plan de Azure Functions

La validación ARM rechazó el plan Y1 Linux. Vuelve a ejecutar la versión nueva del preflight, que valida cada plan por separado:

1. Portal de Azure → **Cloud Shell (Bash)** → **Manage files → Upload** → `azure-preflight.sh` (del paquete `preflight-multinube`).
2. Comprueba que llegó intacto y ejecútalo:
   ```bash
   sha256sum azure-preflight.sh   # 444c97b04bb0986a25228048dcbdf2cd8613b742052ec9487a76b753f1a72444
   bash azure-preflight.sh
   ```
3. Anota la fila **"Plan recomendado para el MVP"** de la sección 6: `flex`, `consumo-windows` o `consumo-linux`. Lo usarás en el paso 6.

Opcional, para cuidar el crédito: AWS Console → EC2 → detén la instancia `t3.micro` de otro laboratorio (unos US$7.6 al mes).

## 2. Crear el repositorio y el Codespace

1. GitHub → **New repository** → nombre `mvp-matricula`, **Private**, marca **Add a README** → Create.
2. **Settings → Actions → General → Disable actions → Save.** Es temporal: así el primer push no lanza el pipeline antes de que existan las credenciales.
3. **Code → Codespaces → Create codespace on main.**
4. Arrastra `mvp-matricula-alternativa-a.zip` al explorador de archivos del Codespace y, en la terminal:
   ```bash
   unzip -q mvp-matricula-alternativa-a.zip
   cp -r mvp-matricula/. . && rm -rf mvp-matricula mvp-matricula-alternativa-a.zip
   git add . && git commit -m "MVP Matrícula Digital - Alternativa A" && git push
   ```
5. Aplica el devcontainer (Terraform, Node 22, AWS CLI, Azure CLI, gcloud, gh y las dependencias de los servicios). Usa **una** de estas opciones:
   - **Ctrl+Shift+P → "Codespaces: Rebuild Container".** Si aparece `command 'github.codespaces.rebuildEnvironment' not found`, la extensión de Codespaces no está cargada en esa ventana: usa la opción siguiente.
   - **Crear un Codespace nuevo** (lo más simple): confirma que el push llegó (`git log origin/main --oneline -1` y que exista `.devcontainer/devcontainer.json` en GitHub), luego github.com/codespaces → **⋯ → Delete** en el Codespace actual → en el repositorio, **Code → Codespaces → Create codespace on main**. El nuevo se construye con el devcontainer (tarda de 3 a 5 minutos).
   - **Desde la terminal**: `gh codespace rebuild -c "$CODESPACE_NAME"` (si responde que falta permiso, usa la opción anterior).
   - **Instalar las herramientas en el Codespace actual** (si después de lo anterior `terraform` sigue sin existir): `bash scripts/instalar-herramientas.sh`. Tarda unos 3 minutos y deja todo listo sin depender del devcontainer.
   Si después de esto `terraform` (u otra herramienta) sigue sin existir, el Codespace se abrió sin el devcontainer. Puede ser el Codespace anterior o el **modo de recuperación**: una imagen Alpine sin `apt-get`, que se reconoce con `cat /etc/os-release`. El motivo del fallo está en `/workspaces/.codespaces/.persistedshare/creation.log`. Tienes dos salidas:
   - **Recomendada:** sube a `main` el `.devcontainer/` corregido de este zip, borra el Codespace y crea uno nuevo.
   - **Inmediata:** `bash .devcontainer/instalar-herramientas.sh` instala lo que falte con apt, apk o dnf; en Alpine, Azure CLI se instala con pip y tarda unos minutos más.
6. Comprueba las herramientas:
   ```bash
   terraform version && node --version && aws --version && az version -o tsv && gcloud --version | head -1 && gh --version | head -1
   ```

## 3. Iniciar sesión en las tres nubes (en el Codespace)

**AWS (Learner Lab).** En la página del laboratorio: **Start Lab** → espera a que el indicador esté en verde → **AWS Details → AWS CLI: Show**. Copia el bloque `[default]` en el Codespace:
```bash
mkdir -p ~/.aws && code ~/.aws/credentials      # pega el bloque [default] y guarda
aws configure set region us-east-1
aws sts get-caller-identity                     # debe mostrar assumed-role/voclabs/...
```

**Azure**
```bash
az login --use-device-code --tenant c6259f2e-86a0-426b-95e0-6ce33cae175f
az account set --subscription dae9efe2-426a-42a6-bc31-f93b033c296f
export ARM_SUBSCRIPTION_ID=dae9efe2-426a-42a6-bc31-f93b033c296f
```

**GCP**
```bash
gcloud auth login --no-launch-browser
gcloud config set project utec-posgrado-01
gcloud auth application-default login --no-launch-browser
gcloud auth application-default set-quota-project utec-posgrado-01
```

**GitHub.** El token automático del Codespace no puede crear variables ni secretos; inicia sesión con tu usuario:
```bash
unset GITHUB_TOKEN
gh auth login -h github.com -p https -w
gh repo view --json nameWithOwner -q .nameWithOwner   # anota <usuario>/mvp-matricula
```

## 4. Bootstrap: estado remoto e identidades del pipeline

```bash
cd infra/bootstrap
cp terraform.tfvars.example terraform.tfvars
code terraform.tfvars        # github_repo = "<usuario>/mvp-matricula"; el resto ya trae los valores del preflight
terraform init
terraform apply              # revisa el plan y escribe yes
```

Lo que crea:

| Nube | Recursos |
| --- | --- |
| AWS | bucket `mat-csant92-tfstate-182698096164` para el estado de Terraform, creado con la AWS CLI (en Learner Lab no se crean roles) |
| Azure | identidad administrada `id-github-mat-csant92` en el RG, con credenciales federadas para `main`, `pull_request` y el entorno `mvp`, y Contributor sobre el RG |
| GCP | pool `gh-matcsant92` y cuenta `gh-matcsant92` (pipeline); pool `aws-matcsant92`, que solo acepta LabRole de tu cuenta, y cuenta `exp-matcsant92` (exportador a BigQuery) |

Carga las variables en el repositorio y verifica:
```bash
terraform output -raw comandos_gh | bash
gh variable list
terraform output federacion_aws_gcp
```
Deben aparecer `TF_STATE_BUCKET`, `AWS_REGION`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `GCP_PROJECT`, `GCP_WORKLOAD_IDENTITY_PROVIDER` y `GCP_SERVICE_ACCOUNT`.

El tenant de UTEC no permite registrar aplicaciones de Entra ID, por eso el bootstrap usa una identidad administrada (`azure_tipo_identidad = "identidad-administrada"`). Si tu tenant sí lo permitiera, puedes usar `"app"`.

Guarda `infra/bootstrap/terraform.tfstate` fuera del Codespace (clic derecho → Download): no se sube a git y lo necesitarás para destruir el bootstrap.

## 5. Secretos de AWS (Learner Lab)

En Learner Lab no se puede crear el proveedor OIDC de GitHub, así que el pipeline usa las credenciales temporales del laboratorio:
```bash
gh secret set AWS_ACCESS_KEY_ID     --body "$(aws configure get aws_access_key_id)"
gh secret set AWS_SECRET_ACCESS_KEY --body "$(aws configure get aws_secret_access_key)"
gh secret set AWS_SESSION_TOKEN     --body "$(aws configure get aws_session_token)"
```
**Vencen al terminar cada sesión del laboratorio (unas 4 horas).** Antes de cada ejecución del pipeline repite los pasos de AWS del punto 3 y estos tres comandos.

Crea el entorno del despliegue: **Settings → Environments → New environment → `mvp`**. Si el repositorio es público o tienes un plan de pago, puedes agregar "Required reviewers" para aprobar cada apply.

## 6. Revisar `mvp.tfvars` y probar el plan en local

1. Abre `infra/entornos/mvp.tfvars` y ajusta:
   - `azure_plan_funciones` con lo que recomendó el preflight del paso 1;
   - `email_alertas` (opcional) para recibir alarmas y el aviso de presupuesto;
   - el resto ya trae los valores del preflight: LabRole, sin CloudFront, X-Ray ni registro de esquemas, exportador a BigQuery activo y `minutos_reserva = 3` para la demo.
2. Prueba el plan con tus credenciales antes de usar el pipeline: detecta errores en un minuto sin esperar a Actions.
   ```bash
   cd ../                                   # carpeta infra
   cp entornos/backend.hcl.example entornos/backend.hcl
   sed -i 's/<cuenta-aws>/182698096164/' entornos/backend.hcl
   terraform init -backend-config=entornos/backend.hcl
   terraform fmt -recursive
   terraform validate
   terraform plan -var-file=entornos/mvp.tfvars
   ```
   Debe terminar con `Plan: N to add, 0 to change, 0 to destroy`. No ejecutes `apply` aquí: lo hace el pipeline.
3. Sube los cambios:
   ```bash
   cd .. && git add -A && git commit -m "Ajustes de entorno según preflight" && git push
   ```

## 7. Desplegar con el pipeline

1. **Settings → Actions → General → Allow all actions → Save.**
2. **Actions → Terraform MVP → Run workflow** → rama `main`, acción `apply` → Run.

El workflow ejecuta, en orden:

| Job | Qué hace |
| --- | --- |
| `plan` | `terraform plan` con el estado en S3; guarda el plan |
| `apply` | aplica ese mismo plan en las tres nubes (entorno `mvp`) |
| `desplegar-pagos` | publica el código de Azure Functions según `azure_plan_funciones` y espera a que responda |
| `humo` | prueba de humo: reserva → pago → matrícula → alta en el LMS |

Al terminar, el resumen de la ejecución muestra la consola web, la API, la URL de Pagos y el tablero de CloudWatch. Desde ahora, cada merge a `main` que toque `infra/`, `servicios/`, `web/` o `contratos/` repite este proceso, y cada PR recibe el plan como comentario.

## 8. Verificar y demostrar

1. **Consola web**: `https://<api-id>.execute-api.us-east-1.amazonaws.com/consola/index.html` (está en el resumen del apply o en `terraform output consola_web`).
   - Operaciones → **Abrir campaña** (la prueba de humo ya la abrió).
   - App Móvil → código `20231001` → **Matricularme** → **Pagar** → observa los pasos hasta "Alta en el LMS".
   - Mesa de Ayuda → pega el ID de correlación: línea de tiempo con eventos de AWS y Azure.
2. **Actions → Pruebas de confirmación → Run workflow** → elige la prueba:

   | Prueba | Demuestra |
   | --- | --- |
   | `feliz` | flujo completo y tiempo (meta < 12 min) |
   | `doble-pago` | un solo cobro con dos clics |
   | `evento-repetido` | el mismo evento de pago dos veces → una matrícula |
   | `ultimo-cupo` | 5 estudiantes por 1 cupo |
   | `compensacion` | rechazo del Sistema Académico → devolución y cupo liberado |
   | `caos-lms` | reintentos, DLQ y reproceso |
   | `caos-sa` | circuit breaker y recuperación |
   | `analitica` | eventos de S3 a BigQuery con el exportador sin llaves |
   | `carga-k6` | p95 y tasa de error (empieza con 300 usuarios) |

3. **BigQuery** (consola de GCP):
   ```sql
   SELECT tipo, nube, COUNT(*) FROM `utec-posgrado-01.mat_csant92_silver.eventos` GROUP BY 1, 2;
   SELECT * FROM `utec-posgrado-01.mat_csant92_gold.conciliacion_diaria`;
   ```
4. El guion de la exposición está en [guion-demo.md](guion-demo.md).

## 9. Destruir al terminar

1. Renueva los secretos de AWS (paso 5).
2. **Actions → Terraform MVP → Run workflow** → acción `destroy`, confirmación `destruir-mvp`.
3. Solo si ya no volverás a desplegar: en el Codespace, con el `terraform.tfstate` del bootstrap, `cd infra/bootstrap && terraform destroy`. El bucket del estado debe estar vacío; si no, vacíalo primero con `aws s3 rm s3://mat-csant92-tfstate-182698096164 --recursive`.

---

## Problemas comunes

| Síntoma | Causa | Solución |
| --- | --- | --- |
| `ExpiredToken` o `InvalidClientTokenId` en AWS | terminó la sesión de Learner Lab | Start Lab y paso 5 |
| `AADSTS70021` / "No matching federated identity record" | el workflow corrió desde otra rama o con otro entorno | ejecutar desde `main`; el apply usa el entorno `mvp` |
| `apply` falla en `azurerm_service_plan` o en la Function App | el plan elegido no está permitido en el RG | cambiar `azure_plan_funciones` según la sección 6 del preflight de Azure |
| `Service account exp-matcsant92... does not exist` | no se aplicó el bootstrap con `crear_wif_aws_gcp = true` | aplicar el bootstrap o poner `habilitar_exportador_bigquery = false` |
| `desplegar-pagos`: "La Function App no respondió en 3 minutos" | arranque en frío o build remoto lento | Re-run del job; revisar el log de despliegue en el portal (Deployment Center) |
| La prueba `analitica` devuelve 403 de Google STS | el pool `aws-matcsant92` no reconoce el rol | `terraform output federacion_aws_gcp` en el bootstrap: `rol_permitido` debe ser `arn:aws:sts::182698096164:assumed-role/LabRole` |
| `Error acquiring the state lock` | otra ejecución usa el estado | esperar a que termine; si quedó colgado, `terraform force-unlock <id>` en local |
| `s3:GetBucketObjectLockConfiguration ... explicit deny in a service control policy` | `aws_s3_bucket` lee Object Lock y Learner Lab lo niega | ya resuelto con `modulos/bucket_s3_cli`; si quedó un `aws_s3_bucket` en el estado: `terraform state rm <recurso>` |
| `Authorization_RequestDenied` al crear `azuread_application` | el tenant no deja registrar apps | `azure_tipo_identidad = "identidad-administrada"` |
| `MissingSubscriptionRegistration` para `Microsoft.ManagedIdentity` | proveedor no registrado | `az provider register -n Microsoft.ManagedIdentity` (o pedirlo al docente) |
| `Provider produced inconsistent final plan … azurerm_function_app_flex_consumption … site_config[0].cors` | en el primer despliegue la URL del API (origen CORS) aún no existe en el plan; bug del proveedor azurerm | lanzar un apply nuevo (no "Re-run": el plan guardado queda obsoleto). Lo ya creado se conserva y el API ya tiene URL |
| `AADSTS700213 … repo:usuario@123/repo@456` | GitHub emite el `sub` con IDs inmutables | `github_sujeto_repo` en el bootstrap |
| Destroy: `purging Key Vault ... deletedVaults/purge/action ... 403` | purgar exige permisos de suscripción | ya corregido (`purge_soft_delete_on_destroy = false`); el vault queda en borrado temporal 7 días. Relanzar el destroy termina limpio |
| Aviso "terraform fmt" en CI | formato | `terraform fmt -recursive infra` y commit |
