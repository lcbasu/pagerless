resource "aws_sns_topic" "alerts" {
  name = "proofsource-alerts"
}

resource "aws_sns_topic" "critical" {
  name = "proofsource-critical"
}
