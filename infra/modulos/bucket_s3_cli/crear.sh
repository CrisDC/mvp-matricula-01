set -euo pipefail
command -v aws >/dev/null || { echo "Falta la AWS CLI (aws) en este equipo/runner"; exit 1; }

if aws s3api head-bucket --bucket "$NOMBRE" --region "$REGION" >/dev/null 2>&1; then
  echo "El bucket $NOMBRE ya existe y es accesible: se reutiliza"
else
  echo "Creando el bucket $NOMBRE en $REGION"
  if [ "$REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$NOMBRE" --region "$REGION" >/dev/null
  else
    aws s3api create-bucket --bucket "$NOMBRE" --region "$REGION" \
      --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
  fi
  aws s3api wait bucket-exists --bucket "$NOMBRE" --region "$REGION"
fi

if [ -n "${ETIQUETAS:-}" ]; then
  aws s3api put-bucket-tagging --bucket "$NOMBRE" --region "$REGION" --tagging "$ETIQUETAS" \
    || echo "Aviso: no se pudieron poner etiquetas en $NOMBRE (no es bloqueante)"
fi
