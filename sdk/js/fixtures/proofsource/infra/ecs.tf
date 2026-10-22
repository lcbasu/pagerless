resource "aws_iam_role" "ecs_execution" {
  name               = "proofsource-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_ecs_task_definition" "api" {
  family             = "proofsource-api"
  execution_role_arn = aws_iam_role.ecs_execution.arn
  container_definitions = jsonencode([
    {
      name  = "api"
      image = "${aws_ecr_repository.api.repository_url}:latest"
      environment = [
        { name = "PORT", value = "8080" },
      ]
    }
  ])
}

resource "aws_ecs_task_definition" "worker" {
  family             = "proofsource-worker"
  execution_role_arn = aws_iam_role.ecs_execution.arn
  container_definitions = jsonencode([
    {
      name  = "worker"
      image = "${aws_ecr_repository.worker.repository_url}:latest"
      secrets = [
        { name = "TEMPORAL_API_KEY", valueFrom = aws_ssm_parameter.temporal.arn },
      ]
    }
  ])
}

resource "aws_ecs_service" "api" {
  name            = "proofsource-api"
  task_definition = aws_ecs_task_definition.api.arn
  desired_count   = 2
}

resource "aws_ecs_service" "worker" {
  name            = "proofsource-worker"
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = 1
}
