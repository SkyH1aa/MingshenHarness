package worker

type QueueWorker struct {
    History []string
}

func NewQueueWorker() *QueueWorker {
    return &QueueWorker{}
}

func BuildQueueMessage(job string) string {
    return "queue:" + job
}

func (worker *QueueWorker) DispatchJob(message string) {
    worker.History = append(worker.History, message)
}

func (worker *QueueWorker) CompleteJob(message string) {
    worker.History = append(worker.History, "complete:"+message)
}

func ScheduleQueuedJobs(worker *QueueWorker, jobs []string) {
    for _, job := range jobs {
        worker.DispatchJob(BuildQueueMessage(job))
    }
}
