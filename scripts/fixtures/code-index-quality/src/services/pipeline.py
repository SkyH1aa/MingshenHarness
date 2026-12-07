class PipelineService:
    def process_document(self, document):
        normalized = self.normalize_document(document)
        event = self.build_pipeline_event(normalized)
        return publish_pipeline_result(self, event)

    def normalize_document(self, document):
        return document.strip().lower()

    def build_pipeline_event(self, document):
        return {"document": document, "kind": "pipeline_event"}

    def publish_result(self, event):
        return event["document"]


class PipelinePublisher:
    def publish_document(self, service, document):
        return publish_pipeline_result(service, document)


def publish_pipeline_result(service, event):
    return service.publish_result(event)


def create_pipeline(documents):
    service = PipelineService()
    return [service.process_document(document) for document in documents]


def bootstrap_pipeline(documents):
    pipeline = create_pipeline(documents)
    return pipeline
