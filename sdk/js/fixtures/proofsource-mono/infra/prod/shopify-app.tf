resource "aws_ecs_task_definition" "shopify_app" {
  family             = "${var.name}-shopify-app"
  execution_role_arn = module.landing_zone.task_execution_role_arn
  container_definitions = jsonencode([
    {
      name  = "shopify"
      image = local.images.shopify
    }
  ])
}

resource "aws_ecs_service" "shopify_app" {
  name            = "${var.name}-shopify-app"
  task_definition = aws_ecs_task_definition.shopify_app.arn
}

