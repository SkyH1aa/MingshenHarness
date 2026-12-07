class NativeBridge {
public:
    int build_bridge_payload(int value) {
        return value * 3;
    }
};

int send_native_bridge(NativeBridge& bridge, int value) {
    return bridge.build_bridge_payload(value);
}

int prepare_native_bridge(int value) {
    NativeBridge bridge;
    return send_native_bridge(bridge, value);
}
