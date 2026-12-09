# Pipeline en GitHub Actions

## Visión general

| Workflow | Cuándo | Qué hace | Credenciales |
| --- | --- | --- | --- |
| `ci.yml` | cada PR y push a main | pruebas unitarias del core, Outbox contra Azurite, `terraform fmt`/`validate` (infra y bootstrap), Checkov | ninguna |
| `terraform.yml` | PR (cambios en infra, servicios, web o contratos) | `plan` y comentario con el plan en el PR | las tres nubes |
| `terraform.yml` | push a main | `plan` → `apply` del plan revisado (entorno `mvp`) → publicar Azure Functions → prueba de humo | las tres nubes |
| `terraform.yml` | manual | `plan`, `apply` o `destroy` (este último pide escribir `destruir-mvp`) | las tres nubes |
| `pruebas.yml` | manual | pruebas de confirmación del ADR o carga k6 | solo AWS (lee el estado) |

El estado de Terraform vive en S3 con bloqueo nativo (`use_lockfile`, Terraform ≥ 1.10). El código Lambda lo despliega Terraform; el código de Azure Functions lo publica `Azure/functions-action` con build remoto (separa infraestructura de aplicación y evita depender del zip deploy desde Terraform).

## Paso 1 · Preflight (paquete aparte)

Antes de tocar este repositorio, ejecuta los scripts del paquete `preflight-multinube` en AWS CloudShell, Azure Cloud Shell y Google Cloud Shell. Dicen qué permisos, cuotas, políticas y APIs tiene tu cuenta. Con sus resultados se ajustan `infra/entornos/mvp.tfvars`, los interruptores de `infra/bootstrap` y el método de autenticación del pipeline (OIDC o secretos).

## Paso 2 · Bootstrap (una vez)

```bash
cd infra/bootstrap
cp terraform.tfvars.example terraform.tfvars   # github_repo y los interruptores según el preflight
terraform init && terraform apply
terraform output -raw comandos_gh | bash        # carga las variables en el repositorio
```

Crea el bucket del estado y, según los interruptores:

- **AWS**: proveedor OIDC de GitHub y el rol `mat-csant92-github-actions` (PowerUserAccess + IAM limitado a nombres `mat-csant92-*`), con confianza solo para tu repositorio. En Learner Lab usa `crear_oidc_aws = false`: solo se crea el bucket del estado.
- **Azure**: identidad administrada asignada por el usuario (`id-github-mat-csant92`) con credenciales federadas para `main`, `pull_request` y el entorno `mvp`, y Contributor sobre el RG. No requiere registrar apps en Entra ID (con `azure_tipo_identidad = "app"` se usa una app registration).
- **GCP (pipeline)**: el pool `gh-matcsant92` de Workload Identity Federation, limitado a tu repositorio, y la cuenta de servicio `gh-matcsant92` con BigQuery Admin y Browser. No toca tu pool existente `github-pool-csant`.
- **GCP (exportador)**: el pool `aws-matcsant92` con un proveedor AWS que solo acepta `arn:aws:sts::<tu cuenta>:assumed-role/LabRole`, y la cuenta `exp-matcsant92`. La Lambda exportadora la suplanta sin llaves; Terraform le da `dataEditor` solo sobre el dataset bronze.

Aplica el bootstrap **antes** del primer `apply` del pipeline: `infra/` referencia por nombre la cuenta `exp-matcsant92` y el pool `aws-matcsant92`.

El estado del bootstrap queda en local (`infra/bootstrap/terraform.tfstate`, ignorado por git): guárdalo fuera del Codespace si lo vas a destruir.

## Paso 3 · Variables y secretos del repositorio

Variables (Settings → Secrets and variables → Actions → Variables):

| Variable | Ejemplo | Obligatoria |
| --- | --- | --- |
| `TF_STATE_BUCKET` | `mat-csant92-tfstate-123456789012` | sí |
| `AWS_REGION` | `us-east-1` | sí |
| `AWS_ROLE_ARN` | `arn:aws:iam::…:role/mat-csant92-github-actions` | si usas OIDC |
| `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | GUIDs | sí |
| `GCP_PROJECT` | `utec-posgrado-01` | no (valor por defecto) |
| `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT` | `projects/…/providers/github` | si usas WIF |

Secretos de respaldo (solo si alguna nube no permite OIDC):

| Secreto | Cuándo |
| --- | --- |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | AWS Academy Learner Lab (tu caso: `iam:CreateOpenIDConnectProvider` denegado). Cópialas de **Learner Lab → AWS Details → AWS CLI: Show**. Vencen al terminar la sesión (~4 h): actualízalas antes de cada ejecución del pipeline, p. ej. `gh secret set AWS_SESSION_TOKEN --body '<token>'` |
| `AZURE_CLIENT_SECRET` | el tenant no permite credenciales federadas y el docente te dio un service principal con secreto |
| `GCP_CREDENTIALS_JSON` | no se puede crear WIF y las llaves JSON están permitidas |

Crea el entorno `mvp` (Settings → Environments). En repositorios públicos o con plan de pago, agrega "Required reviewers" para aprobar cada apply.

Las variables de Terraform no secretas viven en `infra/entornos/mvp.tfvars` (versionado). Copia ahí lo que recomiende el preflight y, si usas WIF, define `gcp_service_account_transferencias` con la cuenta del pipeline.

## Paso 4 · Ejecutar

1. Abre un PR con cualquier cambio en `infra/` y revisa el plan comentado.
2. Merge a `main`: apply, publicación de Pagos y prueba de humo. El resumen de la ejecución muestra la URL de la consola.
3. Actions → **Pruebas de confirmación** → elige la prueba (o `carga-k6`).
4. Al terminar la demo: Actions → **Terraform MVP** → `destroy` con `destruir-mvp`.

## Trabajar en local contra el mismo estado

```bash
cd infra
cp entornos/backend.hcl.example entornos/backend.hcl   # pon el bucket
terraform init -backend-config=entornos/backend.hcl
terraform plan -var-file=entornos/mvp.tfvars
```

Evita hacer `apply` local y desde el pipeline a la vez: el bloqueo del estado lo impide, pero el pipeline es la fuente de verdad.
