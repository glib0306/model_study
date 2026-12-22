"""Job type -> task function. Keep in step with backend/src/jobs/types.ts."""
from . import backup, data, evaluate, knowledge, models, onnx_tasks, train

TASKS = {
    "model.inspect": models.task_inspect,
    "onnx.infer": onnx_tasks.task_infer,
    "onnx.benchmark": onnx_tasks.task_benchmark,
    "onnx.optimize": onnx_tasks.task_optimize,
    "onnx.quantize": onnx_tasks.task_quantize,
    "dataset.profile": data.task_profile,
    "dataset.transform": data.task_transform,
    "dataset.split": data.task_split,
    "dataset.merge": data.task_merge,
    "dataset.rows": data.task_rows,
    "dataset.export_annotations": data.task_export_annotations,
    "train.run": train.task_train,
    "eval.run": evaluate.task_evaluate,
    "knowledge.ingest": knowledge.task_ingest,
    "backup.create": backup.task_backup,
    "backup.verify": backup.task_verify,
    "backup.extract": backup.task_extract,
}
