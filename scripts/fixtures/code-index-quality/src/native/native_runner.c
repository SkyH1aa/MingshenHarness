static int normalize_native_runner(int value) {
    return value < 0 ? -value : value;
}

int execute_native_runner(int value) {
    return normalize_native_runner(value) + 1;
}

int run_native_workload(int value) {
    return execute_native_runner(value) * 2;
}
