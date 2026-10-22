import json


def lambda_handler(event, context):
    orders = [json.loads(r["body"]) for r in event.get("Records", [])]
    return {"ingested": len(orders)}
