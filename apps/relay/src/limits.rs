//! Abuse limits: token buckets for rates and a per-address gate on connections.

use std::collections::HashMap;
use std::net::IpAddr;

use crate::addresses::AddressRange;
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
    /// Gateway addresses, capped at `max_connections_per_gateway` instead of `…_per_ip`.
    pub gateways: Vec<AddressRange>,
    pub max_connections_per_gateway: usize,
}

impl GateLimits {
    /// The socket cap for one address: a gateway's own, or the per-address one.
    fn cap(&self, ip: &str) -> usize {
        let gateway = ip
            .parse::<IpAddr>()
            .is_ok_and(|address| self.gateways.iter().any(|range| range.contains(address)));

        if gateway { self.max_connections_per_gateway } else { self.max_connections_per_ip }
    }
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
    cap: usize,
    bucket: TokenBucket,
}

/// Admits connections. Network addresses live here only while a connection is open or its
/// bucket is still refilling; they are never logged.
pub struct ConnectionGate {
    limits: GateLimits,
    open: usize,
    ips: HashMap<String, IpState>,
}

impl ConnectionGate {
    pub fn new(limits: GateLimits) -> Self {
        Self { limits, open: 0, ips: HashMap::new() }
    }

    pub fn admit(&mut self, ip: &str, now_ms: f64) -> Option<Refusal> {
        if self.open >= self.limits.max_connections {
            return Some(Refusal::RelayFull);
        }

        let limits = &self.limits;

        let state = self.ips.entry(ip.to_owned()).or_insert_with(|| IpState {
            open: 0,
            cap: limits.cap(ip),
            bucket: TokenBucket::new(
                limits.connects_per_second_per_ip,
                limits.connect_burst_per_ip,
                now_ms,
            ),
        });

        if state.open >= state.cap {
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
            gateways: Vec::new(),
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
            gateways: Vec::new(),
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

    #[test]
    fn a_gateway_address_takes_its_own_cap_and_every_other_address_keeps_the_usual_one() {
        let mut gate = ConnectionGate::new(GateLimits {
            max_connections: 100,
            max_connections_per_ip: 2,
            connects_per_second_per_ip: 100.0,
            connect_burst_per_ip: 100.0,
            gateways: crate::addresses::parse_list("203.0.113.0/24,2001:db8::7").unwrap(),
            max_connections_per_gateway: 5,
        });
        let opened = |gate: &mut ConnectionGate, ip: &str| {
            (0..10).take_while(|_| gate.admit(ip, 0.0).is_none()).count()
        };

        assert_eq!(opened(&mut gate, "203.0.113.9"), 5);
        assert_eq!(gate.admit("203.0.113.9", 0.0), Some(Refusal::TooManyConnections));
        assert_eq!(opened(&mut gate, "2001:db8::7"), 5);
        assert_eq!(opened(&mut gate, "203.0.114.9"), 2);
        assert_eq!(opened(&mut gate, "2001:db8::8"), 2);
        assert_eq!(opened(&mut gate, "not an address"), 2);
    }

    #[test]
    fn a_gateway_is_still_held_to_the_connect_rate_and_the_relay_total() {
        let mut gate = ConnectionGate::new(GateLimits {
            max_connections: 4,
            max_connections_per_ip: 1,
            connects_per_second_per_ip: 1.0,
            connect_burst_per_ip: 3.0,
            gateways: crate::addresses::parse_list("10.0.0.1").unwrap(),
            max_connections_per_gateway: 50,
        });

        assert!((0..3).all(|_| gate.admit("10.0.0.1", 0.0).is_none()));
        assert_eq!(gate.admit("10.0.0.1", 0.0), Some(Refusal::ConnectingTooFast));
        assert_eq!(gate.admit("10.0.0.1", 1000.0), None);
        assert_eq!(gate.admit("10.0.0.1", 5000.0), Some(Refusal::RelayFull));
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
