class LegacyPipelineService:
    def process_document(self, document):
        return document

    def normalize_document(self, document):
        return document


def publish_legacy_pipeline_result(value):
    return value
