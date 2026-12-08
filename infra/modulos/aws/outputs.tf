output "api_url" {
  description = "URL base de las APIs de Canal"
  value       = aws_apigatewayv2_api.api.api_endpoint
}

output "eventos_url" {
  description = "API de Eventos entrantes (destino del Puente de Eventos de Azure)"
  value       = "${aws_apigatewayv2_api.api.api_endpoint}/eventos"
}

output "web_url" {
  description = "Consola web (App Móvil simulada + Mesa de Ayuda)"
  value       = var.habilitar_cloudfront ? "https://${aws_cloudfront_distribution.web[0].domain_name}" : "${aws_apigatewayv2_api.api.api_endpoint}/consola/index.html"
}

output "origen_web" {
  description = "Origen (esquema + host) desde el que el navegador llama a la pasarela de Azure"
  value       = var.habilitar_cloudfront ? "https://${aws_cloudfront_distribution.web[0].domain_name}" : aws_apigatewayv2_api.api.api_endpoint
}

output "saga_arn" {
  value = aws_sfn_state_machine.saga.arn
}

output "bus_eventos" {
  value = aws_cloudwatch_event_bus.matricula.name
}

output "bucket_bronze" {
  value = aws_s3_bucket.bronze.bucket
}

output "dashboard_url" {
  value = "https://${local.region}.console.aws.amazon.com/cloudwatch/home?region=${local.region}#dashboards:name=${aws_cloudwatch_dashboard.campana.dashboard_name}"
}

output "transfer_access_key_id" {
  value     = try(aws_iam_access_key.transfer[0].id, "")
  sensitive = true
}

output "transfer_secret_access_key" {
  value     = try(aws_iam_access_key.transfer[0].secret, "")
  sensitive = true
}
