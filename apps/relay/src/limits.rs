//! Abuse limits: token buckets for rates and a per-address gate on connections.

use std::collections::HashMap;

use crate::wire::Address;

/// Refills `per_second` tokens a second up to `burst`; `take` fails without spending when short.
#[derive(Debug)]
pub struct TokenBucket {
    per_second: f64,
    burst: f64,
    tokens: f64,
    last_ms: f64,
}

impl TokenBucket {
    pub fn new(per_second: f64, burst: f64, now_ms: f64) -> Self {
        Self { per_second, burst, tokens: burst, last_ms: now_ms }
    }

    pub fn take(&mut self, count: f64, now_ms: f64) -> bool {
        let refill = (now_ms - self.last_ms) / 1000.0 * self.per_second;
        self.tokens = self.burst.min(self.tokens + refill);
        self.last_ms = now_ms;

        if self.tokens < count {
            return false;
        }

        self.tokens -= count;

        true
    }
}

#[derive(Clone, Debug)]
pub struct GateLimits {
    pub max_connections: usize,
    pub max_connections_per_ip: usize,
    pub connects_per_second_per_ip: f64,
    pub connect_burst_per_ip: f64,
    /// Gateway public keys: a socket that proves one is capped per key, not per address.
    pub gateway_keys: Vec<[u8; 32]>,
    pub max_connections_per_gateway: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    RelayFull,
    TooManyConnections,
    ConnectingTooFast,
}

impl Refusal {
    pub fn as_str(self) -> &'static str {
        match self {
            Refusal::RelayFull => "relay-full",
            Refusal::TooManyConnections => "too-many-connections",
            Refusal::ConnectingTooFast => "connecting-too-fast",
        }
    }

    /// The HTTP status a refused upgrade gets.
    pub fn status(self) -> u16 {
        if self == Refusal::RelayFull { 503 } else { 429 }
    }
}

struct IpState {
    open: usize,
    bucket: TokenBucket,
}

/// Admits connections. Network addresses live here only while a connection is open or its
/// bucket is still refilling; they are never logged.
pub struct ConnectionGate {
    limits: GateLimits,
    open: usize,
    ips: HashMap<String, IpState>,
    /// Sockets counted under each gateway key, by its index in `gateway_keys`.
    gateways: Vec<usize>,
}

impl ConnectionGate {
    pub fn new(limits: GateLimits) -> Self {
        let gateways = vec![0; limits.gateway_keys.len()];

        Self { limits, open: 0, ips: HashMap::new(), gateways }
    }

    pub fn admit(&mut self, ip: &str, now_ms: f64) -> Option<Refusal> {
        if self.open >= self.limits.max_connections {
            return Some(Refusal::RelayFull);
        }

        let limits = &self.limits;

        let state = self.ips.entry(ip.to_owned()).or_insert_with(|| IpState {
            open: 0,
            bucket: TokenBucket::new(
                limits.connects_per_second_per_ip,
                limits.connect_burst_per_ip,
                now_ms,
            ),
        });

        if state.open >= limits.max_connections_per_ip {
            return Some(Refusal::TooManyConnections);
        }

        if !state.bucket.take(1.0, now_ms) {
            return Some(Refusal::ConnectingTooFast);
        }

        state.open += 1;
        self.open += 1;

        None
    }

    pub fn release(&mut self, ip: &str) {
        let Some(state) = self.ips.get_mut(ip) else { return };
        state.open = state.open.saturating_sub(1);
        self.open = self.open.saturating_sub(1);
    }

    /// Moves one of `ip`'s sockets to gateway key `key`'s count, when the key has room.
    pub fn to_gateway(&mut self, ip: &str, key: usize) -> bool {
        let cap = self.limits.max_connections_per_gateway;
        let (Some(state), Some(count)) = (self.ips.get_mut(ip), self.gateways.get_mut(key)) else {
            return false;
        };

        if *count >= cap || state.open == 0 {
            return false;
        }

        *count += 1;
        state.open -= 1;

        true
    }

    /// Releases a socket counted under gateway key `key`.
    pub fn release_gateway(&mut self, key: usize) {
        let Some(count) = self.gateways.get_mut(key) else { return };
        *count = count.saturating_sub(1);
        self.open = self.open.saturating_sub(1);
    }

    /// Forgets addresses with nothing open, so the map does not grow with every visitor.
    pub fn sweep(&mut self) {
        self.ips.retain(|_, state| state.open > 0);
    }

    pub fn connections(&self) -> usize {
        self.open
    }
}

/// Wake budgets per host relay address, so reconnecting doesn't refill them. An entry goes
/// once it has been idle long enough to have refilled, when it would be new again anyway.
pub struct WakeLimiter {
    per_minute: f64,
    burst: f64,
    buckets: HashMap<Address, (TokenBucket, f64)>,
}

impl WakeLimiter {
    pub fn new(per_minute: f64, burst: f64) -> Self {
        Self { per_minute, burst, buckets: HashMap::new() }
    }

    pub fn take(&mut self, address: Address, now_ms: f64) -> bool {
        let (per_minute, burst) = (self.per_minute, self.burst);

        let entry = self
            .buckets
            .entry(address)
            .or_insert_with(|| (TokenBucket::new(per_minute / 60.0, burst, now_ms), 0.0));

        entry.1 = now_ms;

        entry.0.take(1.0, now_ms)
    }

    pub fn sweep(&mut self, now_ms: f64) {
        let refill_ms = self.burst / self.per_minute * 60_000.0;
        self.buckets.retain(|_, (_, last)| now_ms - *last <= refill_ms);
    }

    #[cfg(test)]
    pub fn size(&self) -> usize {
        self.buckets.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_bucket_refuses_past_its_burst_and_refills_with_time() {
        let mut bucket = TokenBucket::new(10.0, 20.0, 0.0);

        assert_eq!((0..25).filter(|_| bucket.take(1.0, 0.0)).count(), 20);
        assert_eq!((0..10).filter(|_| bucket.take(1.0, 500.0)).count(), 5);
    }

    #[test]
    fn a_take_that_is_refused_spends_nothing() {
        let mut bucket = TokenBucket::new(1.0, 10.0, 0.0);

        assert!(!bucket.take(11.0, 0.0));
        assert!(bucket.take(10.0, 0.0));
    }

    #[test]
    fn the_gate_refuses_a_fast_connector_and_a_full_relay() {
        let mut gate = ConnectionGate::new(GateLimits {
            max_connections: 3,
            max_connections_per_ip: 10,
            connects_per_second_per_ip: 1.0,
            connect_burst_per_ip: 2.0,
            gateway_keys: Vec::new(),
            max_connections_per_gateway: 10,
        });

        assert_eq!(gate.admit("a", 0.0), None);
        assert_eq!(gate.admit("a", 0.0), None);
        assert_eq!(gate.admit("a", 0.0), Some(Refusal::ConnectingTooFast));
        assert_eq!(gate.admit("a", 1000.0), None);
        assert_eq!(gate.admit("b", 1000.0), Some(Refusal::RelayFull));
        gate.release("a");
        assert_eq!(gate.admit("b", 1000.0), None);
        assert_eq!(gate.connections(), 3);
    }

    #[test]
    fn the_gate_caps_one_address_and_frees_it_on_release() {
        let mut gate = ConnectionGate::new(GateLimits {
            max_connections: 100,
            max_connections_per_ip: 2,
            connects_per_second_per_ip: 100.0,
            connect_burst_per_ip: 100.0,
            gateway_keys: Vec::new(),
            max_connections_per_gateway: 2,
        });

        assert_eq!(gate.admit("a", 0.0), None);
        assert_eq!(gate.admit("a", 0.0), None);
        assert_eq!(gate.admit("a", 0.0), Some(Refusal::TooManyConnections));
        assert_eq!(gate.admit("b", 0.0), None);
        gate.release("a");
        assert_eq!(gate.admit("a", 0.0), None);
        gate.release("b");
        gate.sweep();
        assert_eq!(gate.connections(), 2);
    }

    fn gateway_gate(max_connections: usize, per_ip: usize, burst: f64) -> ConnectionGate {
        ConnectionGate::new(GateLimits {
            max_connections,
            max_connections_per_ip: per_ip,
            connects_per_second_per_ip: 1.0,
            connect_burst_per_ip: burst,
            gateway_keys: vec![[1; 32], [2; 32]],
            max_connections_per_gateway: 3,
        })
    }

    #[test]
    fn a_socket_moved_to_a_gateway_key_frees_its_address_until_the_key_is_full() {
        let mut gate = gateway_gate(100, 2, 100.0);
        let mut moved = 0;

        // One shared address: each socket is admitted under it, then moves to key 0.
        for _ in 0..5 {
            assert_eq!(gate.admit("a", 0.0), None);
            moved += usize::from(gate.to_gateway("a", 0));
        }

        assert_eq!(moved, 3);
        // The two that key 0 had no room for stay on the address, which is now full.
        assert_eq!(gate.admit("a", 0.0), Some(Refusal::TooManyConnections));
        // Each key has its own cap.
        gate.release("a");
        assert_eq!(gate.admit("a", 0.0), None);
        assert!(gate.to_gateway("a", 1));
        // A socket under a key that closes makes room on that key.
        gate.release_gateway(0);
        assert!(gate.to_gateway("a", 0));
        assert!(!gate.to_gateway("a", 7));
        assert_eq!(gate.connections(), 4);
    }

    #[test]
    fn a_gateway_is_still_held_to_the_connect_rate_and_the_relay_total() {
        let mut gate = gateway_gate(4, 1, 3.0);
        let admit = |gate: &mut ConnectionGate, now| {
            let refused = gate.admit("10.0.0.1", now);
            if refused.is_none() {
                assert!(gate.to_gateway("10.0.0.1", 0) || gate.to_gateway("10.0.0.1", 1));
            }
            refused
        };

        assert!((0..3).all(|_| admit(&mut gate, 0.0).is_none()));
        assert_eq!(admit(&mut gate, 0.0), Some(Refusal::ConnectingTooFast));
        assert_eq!(admit(&mut gate, 1000.0), None);
        assert_eq!(admit(&mut gate, 5000.0), Some(Refusal::RelayFull));
    }

    #[test]
    fn a_wake_budget_survives_until_it_would_have_refilled() {
        let host = Address::of_key(&[1u8; 32]);
        let mut wakes = WakeLimiter::new(60.0, 2.0);

        assert!(wakes.take(host, 0.0));
        assert!(wakes.take(host, 0.0));
        assert!(!wakes.take(host, 0.0));
        wakes.sweep(1_000.0);
        assert_eq!(wakes.size(), 1);
        assert!(wakes.take(host, 1_000.0));
        wakes.sweep(3_100.0);
        assert_eq!(wakes.size(), 0);
    }
}
