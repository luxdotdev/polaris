//! Abuse limits: token buckets for rates and a per-address gate on connections.

use std::collections::HashMap;
use std::net::IpAddr;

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
        // A clock that steps back refills nothing.
        let refill = (now_ms - self.last_ms).max(0.0) / 1000.0 * self.per_second;
        self.tokens = self.burst.min(self.tokens + refill);
        self.last_ms = now_ms;

        if self.tokens < count {
            return false;
        }

        self.tokens -= count;

        true
    }

    /// How long after `now_ms`, the time of its last `take`, one token will be there.
    pub fn wait_ms(&self) -> f64 {
        (1.0 - self.tokens).max(0.0) / self.per_second * 1000.0
    }

    /// Whether the bucket would be back at its burst by `now_ms`, as good as a new one.
    pub fn refilled(&self, now_ms: f64) -> bool {
        self.tokens + (now_ms - self.last_ms) / 1000.0 * self.per_second >= self.burst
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

    /// Forgets addresses with nothing open whose connect bucket has refilled, so the map
    /// does not grow with every visitor and a sweep never hands back spent connects.
    pub fn sweep(&mut self, now_ms: f64) {
        self.ips.retain(|_, state| state.open > 0 || !state.bucket.refilled(now_ms));
    }

    pub fn connections(&self) -> usize {
        self.open
    }
}

/// Sockets accepted and not yet upgraded, which the gate does not count: in all, and per
/// address when the peer is the client. Behind a trusted proxy every peer is the proxy, so
/// `per_ip` is none and only the total binds.
pub struct Handshakes {
    max: usize,
    per_ip: Option<usize>,
    open: usize,
    ips: HashMap<IpAddr, usize>,
}

impl Handshakes {
    pub fn new(max: usize, per_ip: Option<usize>) -> Self {
        Self { max, per_ip, open: 0, ips: HashMap::new() }
    }

    /// Counts a socket from `peer`, or says why it may not wait; `end` undoes it.
    pub fn begin(&mut self, peer: IpAddr) -> Option<Refusal> {
        if self.open >= self.max {
            return Some(Refusal::RelayFull);
        }

        if let Some(cap) = self.per_ip {
            let held = self.ips.get(&peer).copied().unwrap_or(0);

            if held >= cap {
                return Some(Refusal::TooManyConnections);
            }

            self.ips.insert(peer, held + 1);
        }

        self.open += 1;

        None
    }

    pub fn end(&mut self, peer: IpAddr) {
        self.open = self.open.saturating_sub(1);
        let Some(held) = self.ips.get_mut(&peer) else { return };
        *held -= 1;

        if *held == 0 {
            self.ips.remove(&peer);
        }
    }
}

/// A push budget per host relay address: wakes have one, Live Activity updates another.
/// Reconnecting doesn't refill it. An entry goes once it has been idle long enough to have
/// refilled, when it would be new again anyway.
pub struct HostBudget {
    per_minute: f64,
    burst: f64,
    buckets: HashMap<Address, (TokenBucket, f64)>,
}

impl HostBudget {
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

    /// Milliseconds, at least 1, until `address`, just refused a `take`, could make one.
    pub fn wait_ms(&self, address: &Address) -> u64 {
        self.buckets.get(address).map_or(1, |(bucket, _)| (bucket.wait_ms().ceil() as u64).max(1))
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
        gate.sweep(0.0);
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
    fn one_address_fills_only_its_share_of_the_handshakes_and_its_entry_goes_with_its_last() {
        let [a, b, c] = [1, 2, 3].map(|n| IpAddr::from([203, 0, 113, n]));
        let mut waiting = Handshakes::new(4, Some(2));

        assert_eq!([waiting.begin(a), waiting.begin(a)], [None, None]);
        assert_eq!(waiting.begin(a), Some(Refusal::TooManyConnections));
        assert_eq!([waiting.begin(b), waiting.begin(c)], [None, None]);
        assert_eq!(waiting.begin(b), Some(Refusal::RelayFull));

        waiting.end(a);
        assert_eq!(waiting.begin(a), None);

        for peer in [a, a, b, c] {
            waiting.end(peer);
        }

        assert!(waiting.ips.is_empty());
    }

    #[test]
    fn a_spent_budget_says_when_its_next_push_can_go() {
        let host = Address::of_key(&[1u8; 32]);
        let mut budget = HostBudget::new(120.0, 1.0);

        assert!(budget.take(host, 1_000.0));
        assert!(!budget.take(host, 1_100.0));
        assert_eq!(budget.wait_ms(&host), 400);
        // The clock stepping back costs the host nothing.
        assert!(!budget.take(host, 0.0));
        assert_eq!(budget.wait_ms(&host), 400);
        assert!(budget.take(host, 400.0));
    }

    #[test]
    fn a_wake_budget_survives_until_it_would_have_refilled() {
        let host = Address::of_key(&[1u8; 32]);
        let mut wakes = HostBudget::new(60.0, 2.0);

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

#[cfg(test)]
mod prop_tests {
    use tear_pbt::prelude::*;

    use super::*;

    const IPS: [&str; 2] = ["10.0.0.1", "10.0.0.2"];

    #[derive(Clone, Debug)]
    enum GateOp {
        Admit { ip: usize, dt_ms: u16 },
        ToGateway { ip: usize, key: usize },
        ReleaseIp { ip: usize },
        ReleaseGateway { key: usize },
        Sweep,
    }

    fn gen_gate_op() -> Gen<GateOp> {
        let ip = r#gen::usize_range(0..=(IPS.len() - 1));
        let key = r#gen::usize_range(0..=1);
        let dt_ms =
            r#gen::frequency([(4, r#gen::constant(0u16)), (1, r#gen::u16_range(1..=1_000))]);

        r#gen::frequency([
            (4, r#gen::tuple((ip.clone(), dt_ms)).map(|(ip, dt_ms)| GateOp::Admit { ip, dt_ms })),
            (
                3,
                r#gen::tuple((ip.clone(), key.clone()))
                    .map(|(ip, key)| GateOp::ToGateway { ip, key }),
            ),
            (2, ip.map(|ip| GateOp::ReleaseIp { ip })),
            (2, key.map(|key| GateOp::ReleaseGateway { key })),
            (2, r#gen::constant(GateOp::Sweep)),
        ])
    }

    fn small_limits() -> GateLimits {
        GateLimits {
            max_connections: 6,
            max_connections_per_ip: 2,
            connects_per_second_per_ip: 1.0,
            connect_burst_per_ip: 2.0,
            gateway_keys: vec![[1; 32], [2; 32]],
            max_connections_per_gateway: 3,
        }
    }

    #[tear_pbt::test]
    fn gate_open_equals_per_ip_plus_per_gateway_counts() {
        property(r#gen::vec(gen_gate_op(), 1..=30), |cx, ops| {
            let limits = small_limits();
            let mut gate = ConnectionGate::new(limits.clone());
            let mut now_ms = 0.0f64;
            let mut ip_open = [0usize; 2];
            let mut gw_open = [0usize; 2];
            let mut moved_to_gw = false;

            for op in &ops {
                match *op {
                    GateOp::Admit { ip, dt_ms } => {
                        now_ms += f64::from(dt_ms);
                        if gate.admit(IPS[ip], now_ms).is_none() {
                            ip_open[ip] += 1;
                        }
                    }
                    GateOp::ToGateway { ip, key } => {
                        if gate.to_gateway(IPS[ip], key) {
                            prop_assert!(
                                ip_open[ip] > 0,
                                "to_gateway-requires-ip-socket: ip={ip} key={key}"
                            );
                            ip_open[ip] -= 1;
                            gw_open[key] += 1;
                            moved_to_gw = true;
                        }
                    }
                    GateOp::ReleaseIp { ip } => {
                        if ip_open[ip] > 0 {
                            gate.release(IPS[ip]);
                            ip_open[ip] -= 1;
                        }
                    }
                    GateOp::ReleaseGateway { key } => {
                        if gw_open[key] > 0 {
                            gate.release_gateway(key);
                            gw_open[key] -= 1;
                        }
                    }
                    GateOp::Sweep => {
                        gate.sweep(now_ms);
                    }
                }

                let actual_ip_sum: usize = gate.ips.values().map(|s| s.open).sum();
                let actual_gw_sum: usize = gate.gateways.iter().sum();
                let model_total: usize =
                    ip_open.iter().sum::<usize>() + gw_open.iter().sum::<usize>();

                prop_assert_eq!(
                    gate.open,
                    actual_ip_sum + actual_gw_sum,
                    "gate-open-equals-ip-plus-gateway"
                );
                prop_assert_eq!(gate.open, model_total, "gate-open-equals-model");
                prop_assert!(gate.open <= limits.max_connections, "within-max-connections");

                for (i, &expected) in ip_open.iter().enumerate() {
                    let got = gate.ips.get(IPS[i]).map_or(0, |s| s.open);
                    prop_assert_eq!(got, expected, "ip-open-matches-model: ip={i}");
                    prop_assert!(got <= limits.max_connections_per_ip, "within-per-ip-cap");
                }

                for (k, &expected) in gw_open.iter().enumerate() {
                    prop_assert_eq!(gate.gateways[k], expected, "gw-open-matches-model: key={k}");
                    prop_assert!(
                        gate.gateways[k] <= limits.max_connections_per_gateway,
                        "within-per-gateway-cap"
                    );
                }
            }

            cx.collect(if moved_to_gw { "used-gateway" } else { "ip-only" });
        })
        .failure_dir("none")
        .check();
    }

    // Regression: limits-sweep-resets-connect-bucket (ENG-1463). Replay it with
    // PBT_REPLAY=tpbt1_VFBCVAEAV_CBjLw3SIATAAEAAAUAAAIAAAIAAQIAAQUAAAIAAAIAAQIABAUAAQIAAAUAAAIAAAIAAQIAAAUAAAIAAAIAAAIAEwAAEwEAEwIABAMBAwQCAgMDAQIEBAMFAwQGAgIIAgMJAQIKBAMLAwQMAgMNAQIOBAMPAwQQAgMRAYVpWEU
    #[tear_pbt::test]
    fn gate_connect_rate_bucket_survives_gateway_promotion_and_sweep() {
        property(r#gen::vec(gen_gate_op(), 1..=30), |_cx, ops| {
            let limits = small_limits();
            let mut gate = ConnectionGate::new(limits.clone());
            let mut now_ms = 0.0f64;
            let mut ip_open = [0usize; 2];
            let mut gw_open = [0usize; 2];
            // Independent per-IP connect-rate oracle that is never reset early by sweep.
            let mut oracle: [Option<TokenBucket>; 2] = [None, None];

            for op in &ops {
                match *op {
                    GateOp::Admit { ip, dt_ms } => {
                        now_ms += f64::from(dt_ms);
                        let total_open: usize =
                            ip_open.iter().sum::<usize>() + gw_open.iter().sum::<usize>();
                        let pre_blocked = total_open >= limits.max_connections
                            || ip_open[ip] >= limits.max_connections_per_ip;

                        let refusal = gate.admit(IPS[ip], now_ms);
                        if !pre_blocked {
                            let bucket = oracle[ip].get_or_insert_with(|| {
                                TokenBucket::new(
                                    limits.connects_per_second_per_ip,
                                    limits.connect_burst_per_ip,
                                    now_ms,
                                )
                            });
                            let oracle_allowed = bucket.take(1.0, now_ms);
                            prop_assert_eq!(
                                refusal.is_none(),
                                oracle_allowed,
                                "connect-rate-preserved-across-sweep: ip={} now_ms={now_ms} refusal={refusal:?} oracle_allowed={oracle_allowed}",
                                IPS[ip]
                            );
                        }
                        if refusal.is_none() {
                            ip_open[ip] += 1;
                        }
                    }
                    GateOp::ToGateway { ip, key } => {
                        if gate.to_gateway(IPS[ip], key) {
                            ip_open[ip] -= 1;
                            gw_open[key] += 1;
                        }
                    }
                    GateOp::ReleaseIp { ip } => {
                        if ip_open[ip] > 0 {
                            gate.release(IPS[ip]);
                            ip_open[ip] -= 1;
                        }
                    }
                    GateOp::ReleaseGateway { key } => {
                        if gw_open[key] > 0 {
                            gate.release_gateway(key);
                            gw_open[key] -= 1;
                        }
                    }
                    GateOp::Sweep => {
                        gate.sweep(now_ms);
                    }
                }
            }
        })
        .failure_dir("none")
        .check();
    }

    // Regression: limits-sweep-resets-connect-bucket (ENG-1463).
    #[test]
    fn a_sweep_after_gateway_promotion_keeps_the_address_connect_bucket() {
        let mut gate = ConnectionGate::new(small_limits());
        assert_eq!(gate.admit("10.0.0.1", 0.0), None);
        assert!(gate.to_gateway("10.0.0.1", 0));
        // Every socket of 10.0.0.1 is under key 0 now; its bucket still has one token spent.
        gate.sweep(0.0);
        assert_eq!(gate.admit("10.0.0.1", 0.0), None);
        assert_eq!(gate.admit("10.0.0.1", 0.0), Some(Refusal::ConnectingTooFast));
        gate.release("10.0.0.1");
        // Once the bucket has refilled (2 tokens at 1/s), the address is forgotten.
        gate.sweep(1_999.0);
        assert!(gate.ips.contains_key("10.0.0.1"));
        gate.sweep(2_000.0);
        assert!(!gate.ips.contains_key("10.0.0.1"));
    }
}
