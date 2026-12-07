#[derive(Clone, Copy)]
pub enum CacheState {
    Empty,
    Ready,
}

pub struct CacheEngine {
    state: CacheState,
    entries: Vec<String>,
}

trait CachePolicy {
    fn policy_name(&self) -> String;
}

impl CacheEngine {
    pub fn lookup_cache_entry(&self, key: &str) -> Option<String> {
        self.entries.iter().find(|entry| entry == &key).cloned()
    }

    pub fn insert_cache_entry(&mut self, value: String) {
        self.entries.push(value);
    }
}

pub fn create_cache_engine() -> CacheEngine {
    CacheEngine {
        state: CacheState::Ready,
        entries: Vec::new(),
    }
}

pub fn evict_cache_entry(engine: &mut CacheEngine) {
    engine.entries.pop();
}

pub fn maintain_cache(engine: &mut CacheEngine) {
    evict_cache_entry(engine);
}
