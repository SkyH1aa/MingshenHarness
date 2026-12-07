public class ControllerService {
    public String routeControllerRequest(String payload) {
        String normalized = validateControllerPayload(payload);
        return executeControllerRoute(normalized);
    }

    public String validateControllerPayload(String payload) {
        return payload.trim();
    }

    private String executeControllerRoute(String payload) {
        return "controller:" + payload;
    }
}

class ControllerAudit {
    public String auditControllerRequest(String value) {
        return value;
    }
}
