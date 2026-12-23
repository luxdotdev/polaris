use std::collections::BTreeMap;

use tear_pbt::prelude::*;

use super::*;

const HOSTS: u8 = 8;
const DEVICES: [u8; 2] = [98, 99];
const TOKENS: [&str; 2] = ["aa", "bb"];

fn addr(n: u8) -> Address {
    Address::parse(format!("{n:02}{}", "A".repeat(20)).as_bytes()).unwrap()
}

#[derive(Clone, Debug)]
enum LiveOp {
    Put { host: u8, dev: usize, tok: usize, leave: bool, active: bool, alert: bool, dt: u16 },
    Unlisted { host: u8, keep0: bool, keep1: bool, dt: u16 },
    HostGone { host: u8 },
    HostBack { host: u8 },
    FireTimer { idx: usize, dt: u16 },
    FireAway { idx: usize, dt: u16 },
    Delivered { idx: usize, unregistered: bool },
}

fn gen_op() -> Gen<LiveOp> {
    let host = r#gen::u8_range(0..=(HOSTS - 1));
    let bin = r#gen::frequency([(4, r#gen::constant(0usize)), (1, r#gen::constant(1usize))]);
    let dt = r#gen::frequency([(3, r#gen::constant(0u16)), (2, r#gen::u16_range(1..=100))]);
    let idx = r#gen::usize_range(0..=7);

    r#gen::frequency([
        (
            6,
            r#gen::tuple((
                host.clone(),
                bin.clone(),
                bin,
                r#gen::bool_with_prob(0.15),
                r#gen::bool(),
                r#gen::bool_with_prob(0.25),
                dt.clone(),
            ))
            .map(|(host, dev, tok, leave, active, alert, dt)| LiveOp::Put {
                host,
                dev,
                tok,
                leave,
                active,
                alert,
                dt,
            }),
        ),
        (
            1,
            r#gen::tuple((host.clone(), r#gen::bool(), r#gen::bool(), dt.clone()))
                .map(|(host, keep0, keep1, dt)| LiveOp::Unlisted { host, keep0, keep1, dt }),
        ),
        (1, host.clone().map(|host| LiveOp::HostGone { host })),
        (1, host.map(|host| LiveOp::HostBack { host })),
        (2, r#gen::tuple((idx.clone(), dt.clone())).map(|(idx, dt)| LiveOp::FireTimer { idx, dt })),
        (1, r#gen::tuple((idx.clone(), dt)).map(|(idx, dt)| LiveOp::FireAway { idx, dt })),
        (
            1,
            r#gen::tuple((idx, r#gen::bool()))
                .map(|(idx, unregistered)| LiveOp::Delivered { idx, unregistered }),
        ),
    ])
}

fn test_limits() -> LiveLimits {
    LiveLimits {
        max_activities: 3,
        max_per_host: 2,
        interval_ms: 60,
        host_gone_ms: 40,
        // One every 30 ms, so a wait for budget is never longer than the interval.
        updates_per_minute: 2_000.0,
        update_burst: 2.0,
    }
}

struct Tracker {
    live: Activities,
    now_ms: u64,
    seq: u64,
    timers: Vec<(Key, u64, u64)>,
    aways: Vec<(Address, u64)>,
    sent: Vec<(Key, u64)>,
    /// Currently expected single pending timer per (key, activity_id).
    active_timers: BTreeMap<(Address, String, u64), u64>,
}

impl Tracker {
    fn new() -> Self {
        Self {
            live: Activities::new(test_limits()),
            now_ms: 1_000,
            seq: 0,
            timers: Vec::new(),
            aways: Vec::new(),
            sent: Vec::new(),
            active_timers: BTreeMap::new(),
        }
    }

    fn record(&mut self, effect: Effect) -> Result<Option<Update>, String> {
        match effect {
            Effect::Send(u) => {
                self.active_timers.remove(&(u.key.peer, u.key.token.clone(), u.id));
                self.sent.push((u.key.clone(), u.id));
                if u.slices.len() > MAX_LIVE_HOSTS || u.slices.len() != u.hosts.min(MAX_LIVE_HOSTS)
                {
                    return Err(format!(
                        "slices-count-mismatch: slices={} hosts={}",
                        u.slices.len(),
                        u.hosts
                    ));
                }
                Ok(Some(u))
            }
            Effect::Timer { key, id, timer, wait_ms } => {
                let k = (key.peer, key.token.clone(), id);
                if let Some(prev) = self.active_timers.insert(k, timer) {
                    return Err(format!(
                        "duplicate-pending-timer: prev={prev} new={timer} id={id}"
                    ));
                }
                if wait_ms == 0 || wait_ms > self.live.limits.interval_ms {
                    return Err(format!("timer-wait-out-of-range: wait_ms={wait_ms}"));
                }
                self.timers.push((key, id, timer));
                Ok(None)
            }
            Effect::Away { host, timer, .. } => {
                self.aways.push((host, timer));
                Ok(None)
            }
        }
    }

    fn step(&mut self, op: &LiveOp) -> Result<Option<(String, bool, Update)>, String> {
        let mut alert_check = None;
        match *op {
            LiveOp::Put { host, dev, tok, leave, active, alert, dt } => {
                self.now_ms += u64::from(dt);
                self.seq += 1;
                let tag = format!("h{host}-{}", self.seq);
                let slice = (!leave).then(|| tag.clone());
                let eff = self.live.put(
                    LivePut {
                        host: addr(host),
                        peer: addr(DEVICES[dev]),
                        token: TOKENS[tok].to_owned(),
                        environment: Environment::Sandbox,
                        slice,
                        active,
                        alert,
                    },
                    self.now_ms,
                );
                if let Some(effect) = eff
                    && let Some(u) = self.record(effect)?
                {
                    alert_check = Some((tag, alert && !leave, u));
                }
            }
            LiveOp::Unlisted { host, keep0, keep1, dt } => {
                self.now_ms += u64::from(dt);
                let mut listed = Vec::new();
                if keep0 {
                    listed.push(addr(DEVICES[0]));
                }
                if keep1 {
                    listed.push(addr(DEVICES[1]));
                }
                for eff in self.live.unlisted(addr(host), &listed, self.now_ms) {
                    self.record(eff)?;
                }
            }
            LiveOp::HostGone { host } => {
                if let Some(eff) = self.live.host_gone(addr(host)) {
                    self.record(eff)?;
                }
            }
            LiveOp::HostBack { host } => {
                self.live.host_back(addr(host));
            }
            LiveOp::FireTimer { idx, dt } => {
                self.now_ms += u64::from(dt);
                if let Some((key, id, timer)) = self.timers.get(idx).cloned() {
                    let was_active = self.active_timers.get(&(key.peer, key.token.clone(), id))
                        == Some(&timer)
                        && self.live.activities.get(&key).is_some_and(|a| a.id == id);
                    let eff = self.live.fired(&key, id, timer, self.now_ms);
                    if !was_active && eff.is_some() {
                        return Err(format!("stale-timer-fired: id={id} timer={timer}"));
                    }
                    if let Some(effect) = eff {
                        // It may wait again, for budget, on a new timer.
                        self.active_timers.remove(&(key.peer, key.token.clone(), id));
                        self.record(effect)?;
                    }
                }
            }
            LiveOp::FireAway { idx, dt } => {
                self.now_ms += u64::from(dt);
                if let Some(&(host, timer)) = self.aways.get(idx) {
                    for eff in self.live.stayed_gone(host, timer, self.now_ms) {
                        self.record(eff)?;
                    }
                }
            }
            LiveOp::Delivered { idx, unregistered } => {
                if let Some((key, id)) = self.sent.get(idx).cloned() {
                    let outcome =
                        if unregistered { WakeOutcome::Unregistered } else { WakeOutcome::Sent };
                    if self.live.delivered(&key, id, outcome).is_some() {
                        self.active_timers.remove(&(key.peer, key.token.clone(), id));
                    }
                }
            }
        }
        Ok(alert_check)
    }

    fn check_invariants(&self) -> Result<(), String> {
        if self.live.activities.len() > self.live.limits.max_activities {
            return Err(format!("over-max-activities: {}", self.live.activities.len()));
        }
        for (key, act) in &self.live.activities {
            if act.slots.is_empty() {
                return Err(format!("empty-activity: {key:?}"));
            }
            for host in act.slots.keys() {
                if !self.live.keys_of.get(host).is_some_and(|ks| ks.contains(key)) {
                    return Err(format!("keys_of-missing-inverse: host={host:?} key={key:?}"));
                }
            }
            let tracked = self.active_timers.get(&(key.peer, key.token.clone(), act.id)).copied();
            if act.timer != tracked {
                return Err(format!(
                    "timer-state-mismatch: act={:?} tracked={tracked:?}",
                    act.timer
                ));
            }
        }
        for (host, keys) in &self.live.keys_of {
            if keys.is_empty() {
                return Err(format!("keys_of-empty-entry: host={host:?}"));
            }
            if keys.len() > self.live.limits.max_per_host {
                return Err(format!("over-max-per-host: host={host:?} len={}", keys.len()));
            }
            for key in keys {
                if !self.live.activities.get(key).is_some_and(|a| a.slots.contains_key(host)) {
                    return Err(format!("slots-missing-inverse: host={host:?} key={key:?}"));
                }
            }
        }
        Ok(())
    }
}

#[tear_pbt::test]
fn live_keys_of_and_single_timer_invariants_hold() {
    property(r#gen::vec(gen_op(), 1..=35), |cx, ops| {
        let mut t = Tracker::new();
        let mut max_hosts = 0usize;

        for op in &ops {
            if let Err(err) = t.step(op) {
                prop_assert!(false, "{err}");
            }
            if let Err(err) = t.check_invariants() {
                prop_assert!(false, "{err}");
            }
            for act in t.live.activities.values() {
                max_hosts = max_hosts.max(act.slots.len());
            }
        }

        cx.collect(if max_hosts > MAX_LIVE_HOSTS { "over-6-hosts" } else { "up-to-6-hosts" });
    })
    .runs(200)
    .failure_dir("none")
    .check();
}

/// One host, however it joins, leaves and changes tokens, causes no more routine updates than
/// its burst and what its rate refills, and an update it waits for goes in the end.
#[tear_pbt::test]
fn one_host_s_routine_updates_stay_within_its_budget() {
    let op = r#gen::tuple((
        r#gen::usize_range(0..=1),
        r#gen::bool_with_prob(0.4),
        r#gen::u16_range(0..=20),
        r#gen::bool(),
    ));

    property(r#gen::vec(op, 1..=60), |cx, ops| {
        let limits = test_limits();
        let mut live = Activities::new(limits);
        let mut now_ms = 1_000u64;
        let mut timers: Vec<(u64, Key, u64, u64)> = Vec::new();
        let mut sends = 0usize;
        let mut waited = false;

        for (tok, leave, dt, fire) in ops {
            now_ms += u64::from(dt);
            let mut effects = Vec::new();

            if fire {
                let (due, later) = timers.into_iter().partition(|timer| timer.0 <= now_ms);
                timers = later;
                let due: Vec<(u64, Key, u64, u64)> = due;
                effects.extend(due.iter().map(|(_, key, id, n)| live.fired(key, *id, *n, now_ms)));
            }

            effects.push(live.put(
                LivePut {
                    host: addr(0),
                    peer: addr(DEVICES[0]),
                    token: TOKENS[tok].to_owned(),
                    environment: Environment::Sandbox,
                    slice: (!leave).then(|| "s".to_owned()),
                    active: false,
                    alert: false,
                },
                now_ms,
            ));

            for effect in effects.into_iter().flatten() {
                match effect {
                    Effect::Send(_) => sends += 1,
                    Effect::Timer { key, id, timer, wait_ms } => {
                        waited = true;
                        timers.push((now_ms + wait_ms, key, id, timer));
                    }
                    Effect::Away { .. } => prop_assert!(false, "no host went away"),
                }
            }

            let refilled = (now_ms - 1_000) as f64 * limits.updates_per_minute / 60_000.0;
            prop_assert!(
                sends as f64 <= limits.update_burst + refilled + 1e-6,
                "within-live-budget: sends={sends} refilled={refilled}"
            );
        }

        // Left alone, every pending update goes: no activity waits forever.
        for _ in 0..8 {
            now_ms += limits.interval_ms;
            for (_, key, id, n) in std::mem::take(&mut timers) {
                if let Some(Effect::Timer { key, id, timer, wait_ms }) =
                    live.fired(&key, id, n, now_ms)
                {
                    timers.push((now_ms + wait_ms, key, id, timer));
                }
            }
        }
        prop_assert!(live.activities.values().all(|a| a.timer.is_none()), "every-update-goes");

        cx.collect(if waited { "waited" } else { "never-waited" });
    })
    .runs(300)
    .failure_dir("none")
    .check();
}

#[tear_pbt::test]
fn live_alert_update_always_includes_alerting_host_slice() {
    let put_op =
        r#gen::tuple((r#gen::u8_range(0..=(HOSTS - 1)), r#gen::bool(), r#gen::bool_with_prob(0.3)))
            .map(|(host, active, alert)| LiveOp::Put {
                host,
                dev: 0,
                tok: 0,
                leave: false,
                active,
                alert,
                dt: 0,
            });

    property(r#gen::vec(put_op, 1..=20), |_cx, ops| {
        let mut t = Tracker::new();

        for op in &ops {
            let res = t.step(op);
            if let Err(err) = res {
                prop_assert!(false, "{err}");
                return;
            }
            if let Ok(Some((slice, true, update))) = res {
                prop_assert!(update.alert, "alert-flag-set");
                prop_assert!(
                    update.slices.contains(&slice),
                    "alerting-host-slice-in-update: slice={slice} hosts={} slices={:?}",
                    update.hosts,
                    update.slices
                );
            }
        }
    })
    .runs(200)
    .failure_dir("none")
    .check();
}

#[test]
fn repro_resting_host_alert_past_six_hosts_omits_alerting_slice() {
    let mut live = Activities::new(test_limits());
    for h in 0..6u8 {
        live.put(
            LivePut {
                host: addr(h),
                peer: addr(98),
                token: "aa".to_owned(),
                environment: Environment::Sandbox,
                slice: Some(format!("s{h}")),
                active: true,
                alert: false,
            },
            1_000,
        );
    }
    let eff = live.put(
        LivePut {
            host: addr(6),
            peer: addr(98),
            token: "aa".to_owned(),
            environment: Environment::Sandbox,
            slice: Some("alert-s6".to_owned()),
            active: false,
            alert: true,
        },
        1_000,
    );
    let Some(Effect::Send(update)) = eff else {
        panic!("expected alert send, got {eff:?}");
    };
    assert!(update.alert);
    assert!(
        update.slices.contains(&"alert-s6".to_owned()),
        "alert update omitted alerting host's slice: {:?}",
        update.slices
    );
}

// Even an active 7th host's Needs You alert is dropped when 6 lower-address hosts are active.
#[test]
fn repro_active_seventh_host_alert_omits_alerting_slice() {
    let mut live = Activities::new(test_limits());
    for h in 0..6u8 {
        live.put(
            LivePut {
                host: addr(h),
                peer: addr(98),
                token: "aa".to_owned(),
                environment: Environment::Sandbox,
                slice: Some(format!("s{h}")),
                active: true,
                alert: false,
            },
            1_000,
        );
    }
    let eff = live.put(
        LivePut {
            host: addr(6),
            peer: addr(98),
            token: "aa".to_owned(),
            environment: Environment::Sandbox,
            slice: Some("active-alert-s6".to_owned()),
            active: true,
            alert: true,
        },
        1_000,
    );
    let Some(Effect::Send(update)) = eff else {
        panic!("expected alert send, got {eff:?}");
    };
    assert!(update.alert);
    assert!(
        update.slices.contains(&"active-alert-s6".to_owned()),
        "alert update omitted active 7th host's slice: {:?}",
        update.slices
    );
}
