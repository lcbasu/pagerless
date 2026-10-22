resource "aws_ecs_task_definition" "temporal" {
  family             = "${var.name}-temporal"
  execution_role_arn = module.landing_zone.task_execution_role_arn
  container_definitions = jsonencode([
    {
      name  = "temporal"
      image = local.images.temporal
    }
  ])
}

resource "aws_ecs_service" "temporal" {
  name            = "${var.name}-temporal"
  task_definition = aws_ecs_task_definition.temporal.arn
}

resource "aws_ecs_task_definition" "api" {
  family             = "${var.name}-api"
  execution_role_arn = module.landing_zone.task_execution_role_arn
  container_definitions = jsonencode([
    {
      name  = "api"
      image = local.images.api
      secrets = [
        { name = "DATABASE_URL", valueFrom = "${local.shared}:DATABASE_URL::" },
      ]
    }
  ])
}

resource "aws_ecs_service" "api" {
  name            = "${var.name}-api"
  task_definition = aws_ecs_task_definition.api.arn
}

resource "aws_ecs_task_definition" "worker" {
  family             = "${var.name}-worker"
  execution_role_arn = module.landing_zone.task_execution_role_arn
  container_definitions = jsonencode([
    {
      name  = "worker"
      image = local.images.worker
      secrets = [
        { name = "DATABASE_URL", valueFrom = "${local.shared}:DATABASE_URL::" },
      ]
    }
  ])
}

resource "aws_ecs_service" "worker" {
  name            = "${var.name}-worker"
  task_definition = aws_ecs_task_definition.worker.arn
}

resource "aws_ecs_task_definition" "migrate" {
  family             = "${var.name}-migrate"
  execution_role_arn = module.landing_zone.task_execution_role_arn
  container_definitions = jsonencode([
    {
      name  = "migrate"
      image = local.images.migrate
    }
  ])
}

resource "aws_ecs_task_definition" "ui_edge" {
  family             = "${var.name}-ui-edge"
  execution_role_arn = module.landing_zone.task_execution_role_arn
  container_definitions = jsonencode([
    {
      name  = "dashboard"
      image = local.images.dashboard
    }
  ])
}

resource "aws_ecs_service" "ui_edge" {
  name            = "${var.name}-ui-edge"
  task_definition = aws_ecs_task_definition.ui_edge.arn
}

