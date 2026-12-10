//! Who is online and who may reach whom. A host names its linked devices; a device and a
//! host reach each other only while the host lists the device. Held in memory for the life
//! of the connections, never persisted.

use std::collections::HashMap;
use std::sync::Arc;

use indexmap::IndexSet;

use crate::wire::{Address, Role, presence};

/// A party's connection, as the hub sees it.
pub trait Endpoint {
    fn address(&self) -> Address;
    fn role(&self) -> Role;
    /// Queues a control message, after every data frame already forwarded to this socket.
    fn send(&self, message: &str);
    /// Closes the socket because a newer connection proved the same key.
    fn replace(&self);
}

/// Insertion-ordered, as the TypeScript relay's sets are, so announcements go in one order.
type Addresses = IndexSet<Address>;

pub struct Hub<E: Endpoint> {
    online: HashMap<Address, Arc<E>>,
    /// Host → the devices it links.
    devices_of: HashMap<Address, Addresses>,
    /// Device → the online hosts that link it.
    hosts_of: HashMap<Address, Addresses>,
}

impl<E: Endpoint> Default for Hub<E> {
    fn default() -> Self {
        Self { online: HashMap::new(), devices_of: HashMap::new(), hosts_of: HashMap::new() }
    }
}

impl<E: Endpoint> Hub<E> {
    fn is_current(&self, endpoint: &Arc<E>) -> bool {
        self.online.get(&endpoint.address()).is_some_and(|current| Arc::ptr_eq(current, endpoint))
    }

    /// Registers `endpoint`, replacing an older connection of the same key, and announces it.
    pub fn attach(&mut self, endpoint: Arc<E>, peers: &[Address]) {
        let address = endpoint.address();

        if let Some(previous) = self.online.remove(&address) {
            self.unlist(address);
            previous.replace();
        }

        self.online.insert(address, endpoint.clone());

        if endpoint.role() == Role::Host {
            self.set_peers(&endpoint, peers);
        } else {
            self.announce_to_hosts(address, true);
        }
    }

    /// Removes `endpoint` if it is still the current connection for its key.
    pub fn detach(&mut self, endpoint: &Arc<E>) {
        if !self.is_current(endpoint) {
            return;
        }

        let address = endpoint.address();
        self.online.remove(&address);

        if endpoint.role() == Role::Host {
            self.unlist(address);
        } else {
            self.announce_to_hosts(address, false);
        }
    }

    /// Replaces a host's linked devices, announcing each change to whoever is online. A
    /// socket a newer one replaced changes nothing: the list is the newer socket's now.
    pub fn set_peers(&mut self, host: &Arc<E>, peers: &[Address]) {
        if self.is_current(host) {
            self.list(host.address(), peers.iter().copied().collect());
        }
    }

    /// Forgets everything the host at `address`, now offline, listed.
    fn unlist(&mut self, address: Address) {
        self.list(address, Addresses::new());
        self.devices_of.remove(&address);
    }

    fn list(&mut self, address: Address, after: Addresses) {
        let before = self.devices_of.remove(&address).unwrap_or_default();

        for device in before.iter().filter(|device| !after.contains(*device)) {
            self.forget(address, *device);
            self.announce(address, *device, false);
        }

        for device in after.iter().filter(|device| !before.contains(*device)) {
            self.hosts_of.entry(*device).or_default().insert(address);
            self.announce(address, *device, true);
        }

        self.devices_of.insert(address, after);
    }

    /// Drops `host` from `device`'s hosts, and the entry with its last host.
    fn forget(&mut self, host: Address, device: Address) {
        let Some(hosts) = self.hosts_of.get_mut(&device) else { return };

        if hosts.shift_remove(&host) && hosts.is_empty() {
            self.hosts_of.remove(&device);
        }
    }

    /// The endpoint `from` may deliver to at `to`, or none when it is offline or not linked.
    pub fn route(&self, from: Address, role: Role, to: &Address) -> Option<&Arc<E>> {
        let target = self.online.get(to)?;

        if target.role() == role {
            return None;
        }

        let (host, device) = if role == Role::Host { (from, *to) } else { (*to, from) };

        self.devices_of.get(&host)?.contains(&device).then_some(target)
    }

    /// The online host at `address`, if any.
    pub fn host(&self, address: &Address) -> Option<&Arc<E>> {
        self.endpoint(address, Role::Host)
    }

    pub fn size(&self) -> usize {
        self.online.len()
    }

    fn announce_to_hosts(&self, device: Address, online: bool) {
        let Some(hosts) = self.hosts_of.get(&device) else { return };

        for host in hosts {
            self.announce(*host, device, online);
        }
    }

    /// Tells a host and a device that the other came (both online) or went (whichever is
    /// still online).
    fn announce(&self, host: Address, device: Address, online: bool) {
        let host_endpoint = self.endpoint(&host, Role::Host);
        let device_endpoint = self.endpoint(&device, Role::Device);

        if online && (host_endpoint.is_none() || device_endpoint.is_none()) {
            return;
        }

        if let Some(endpoint) = host_endpoint {
            endpoint.send(&presence(&device, online));
        }

        if let Some(endpoint) = device_endpoint {
            endpoint.send(&presence(&host, online));
        }
    }

    fn endpoint(&self, address: &Address, role: Role) -> Option<&Arc<E>> {
        self.online.get(address).filter(|endpoint| endpoint.role() == role)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    /// An endpoint that records what the hub told it.
    struct Fake {
        address: Address,
        role: Role,
        heard: Mutex<Vec<String>>,
    }

    impl Endpoint for Fake {
        fn address(&self) -> Address {
            self.address
        }

        fn role(&self) -> Role {
            self.role
        }

        fn send(&self, message: &str) {
            self.heard.lock().unwrap().push(message.to_owned());
        }

        fn replace(&self) {
            self.heard.lock().unwrap().push("replaced".to_owned());
        }
    }

    fn address(n: u8) -> Address {
        Address::of_key(&[n; 32])
    }

    fn party(n: u8, role: Role) -> Arc<Fake> {
        Arc::new(Fake { address: address(n), role, heard: Mutex::new(Vec::new()) })
    }

    /// What `party` heard since it was last asked.
    fn heard(party: &Fake) -> Vec<String> {
        std::mem::take(&mut *party.heard.lock().unwrap())
    }

    fn routes(hub: &Hub<Fake>, from: &Fake, to: &Fake) -> bool {
        hub.route(from.address, from.role, &to.address).is_some()
    }

    #[test]
    fn a_host_and_the_device_it_lists_hear_each_other_and_route_both_ways() {
        let mut hub = Hub::default();
        let (host, device) = (party(1, Role::Host), party(2, Role::Device));

        hub.attach(host.clone(), &[device.address]);
        assert_eq!(heard(&host), Vec::<String>::new());
        hub.attach(device.clone(), &[]);

        assert_eq!(heard(&host), [presence(&device.address, true)]);
        assert_eq!(heard(&device), [presence(&host.address, true)]);
        assert!(routes(&hub, &host, &device) && routes(&hub, &device, &host));
    }

    #[test]
    fn nothing_routes_without_the_host_s_listing_or_between_two_of_a_kind() {
        let mut hub = Hub::default();
        let (host, other) = (party(1, Role::Host), party(3, Role::Host));
        let (device, stranger) = (party(2, Role::Device), party(4, Role::Device));

        hub.attach(host.clone(), &[device.address, other.address]);
        hub.attach(other.clone(), &[host.address]);
        hub.attach(device.clone(), &[]);
        hub.attach(stranger.clone(), &[]);

        assert!(!routes(&hub, &stranger, &host) && !routes(&hub, &host, &stranger));
        assert!(!routes(&hub, &host, &other) && !routes(&hub, &other, &host));
        assert!(!routes(&hub, &device, &stranger));
        assert_eq!(heard(&stranger), Vec::<String>::new());
    }

    #[test]
    fn unlinking_announces_both_ways_and_stops_routing() {
        let mut hub = Hub::default();
        let (host, device) = (party(1, Role::Host), party(2, Role::Device));
        hub.attach(host.clone(), &[device.address]);
        hub.attach(device.clone(), &[]);
        heard(&host);
        heard(&device);

        hub.set_peers(&host, &[]);

        assert_eq!(heard(&device), [presence(&host.address, false)]);
        assert_eq!(heard(&host), [presence(&device.address, false)]);
        assert!(!routes(&hub, &device, &host));
    }

    #[test]
    fn a_party_that_leaves_is_announced_gone_and_one_that_returns_is_announced_back() {
        let mut hub = Hub::default();
        let (host, device) = (party(1, Role::Host), party(2, Role::Device));
        hub.attach(host.clone(), &[device.address]);
        hub.attach(device.clone(), &[]);
        heard(&host);

        hub.detach(&device);
        assert_eq!(heard(&host), [presence(&device.address, false)]);
        assert!(!routes(&hub, &host, &device));

        hub.attach(device.clone(), &[]);
        assert_eq!(heard(&host), [presence(&device.address, true)]);
        heard(&device);

        hub.detach(&host);
        assert_eq!(heard(&device), [presence(&host.address, false)]);
        hub.attach(host.clone(), &[device.address]);
        assert_eq!(heard(&device), [presence(&host.address, true)]);
        assert_eq!(hub.size(), 2);
    }

    #[test]
    fn a_newer_connection_replaces_the_older_one_which_then_detaches_as_a_stranger() {
        let mut hub = Hub::default();
        let (host, stale) = (party(1, Role::Host), party(2, Role::Device));
        let fresh =
            Arc::new(Fake { address: stale.address, role: Role::Device, heard: Mutex::default() });
        hub.attach(host.clone(), &[stale.address]);
        hub.attach(stale.clone(), &[]);
        heard(&host);

        hub.attach(fresh.clone(), &[]);
        assert_eq!(heard(&stale), [presence(&host.address, true), "replaced".to_owned()]);

        // The replaced socket closing must not take the new one offline.
        hub.detach(&stale);
        assert!(routes(&hub, &host, &fresh));
        assert!(heard(&host).iter().all(|message| !message.contains("false")));
    }

    #[test]
    fn a_replaced_host_s_listing_goes_with_it_until_the_new_one_lists_again() {
        let mut hub = Hub::default();
        let (old, device) = (party(1, Role::Host), party(2, Role::Device));
        let new =
            Arc::new(Fake { address: old.address, role: Role::Host, heard: Mutex::default() });
        hub.attach(old.clone(), &[device.address]);
        hub.attach(device.clone(), &[]);
        heard(&device);

        hub.attach(new.clone(), &[]);
        assert_eq!(heard(&device), [presence(&old.address, false)]);
        assert!(!routes(&hub, &device, &new));

        hub.set_peers(&new, &[device.address]);
        assert!(routes(&hub, &device, &new));
        heard(&device);

        // The replaced socket can no longer change who the host lists, nor take it offline.
        hub.set_peers(&old, &[]);
        hub.detach(&old);
        assert!(routes(&hub, &device, &new));
        assert_eq!(heard(&device), Vec::<String>::new());
    }

    #[test]
    fn a_device_several_hosts_list_hears_each_and_forgets_each_alone() {
        let mut hub = Hub::default();
        let (studio, laptop) = (party(1, Role::Host), party(3, Role::Host));
        let device = party(2, Role::Device);
        hub.attach(studio.clone(), &[device.address]);
        hub.attach(laptop.clone(), &[device.address]);
        hub.attach(device.clone(), &[]);

        assert_eq!(
            heard(&device),
            [presence(&studio.address, true), presence(&laptop.address, true)]
        );

        hub.detach(&studio);
        assert_eq!(heard(&device), [presence(&studio.address, false)]);
        assert!(routes(&hub, &device, &laptop) && !routes(&hub, &device, &studio));
    }
}

#[cfg(test)]
mod prop_tests {
    use std::collections::{BTreeMap, BTreeSet};
    use std::sync::Mutex;

    use tear_pbt::prelude::*;

    use super::*;

    const KEYS: u8 = 4;

    struct RecordingEndpoint {
        address: Address,
        role: Role,
        messages: Mutex<Vec<String>>,
    }

    impl Endpoint for RecordingEndpoint {
        fn address(&self) -> Address {
            self.address
        }

        fn role(&self) -> Role {
            self.role
        }

        fn send(&self, message: &str) {
            self.messages.lock().unwrap().push(message.to_owned());
        }

        fn replace(&self) {
            self.messages.lock().unwrap().push("replaced".to_owned());
        }
    }

    fn key_address(k: u8) -> Address {
        Address::of_key(&[k; 32])
    }

    #[derive(Clone, Debug)]
    enum HubOp {
        Attach { key: u8, as_host: bool, peers: Vec<u8> },
        DetachCurrent { key: u8 },
        DetachStale { idx: usize },
        SetPeers { key: u8, peers: Vec<u8> },
        SetPeersStale { idx: usize, peers: Vec<u8> },
    }

    fn gen_op() -> Gen<HubOp> {
        let key = r#gen::u8_range(0..=(KEYS - 1));
        let peers = r#gen::vec(r#gen::u8_range(0..=(KEYS - 1)), 0..=4);
        let idx = r#gen::usize_range(0..=7);

        r#gen::frequency([
            (
                4,
                r#gen::tuple((key.clone(), r#gen::bool(), peers.clone()))
                    .map(|(key, as_host, peers)| HubOp::Attach { key, as_host, peers }),
            ),
            (2, key.clone().map(|key| HubOp::DetachCurrent { key })),
            (1, idx.clone().map(|idx| HubOp::DetachStale { idx })),
            (
                3,
                r#gen::tuple((key, peers.clone()))
                    .map(|(key, peers)| HubOp::SetPeers { key, peers }),
            ),
            (1, r#gen::tuple((idx, peers)).map(|(idx, peers)| HubOp::SetPeersStale { idx, peers })),
        ])
    }

    struct HubModel {
        online: BTreeMap<Address, (usize, Role)>,
        listed: BTreeMap<Address, BTreeSet<Address>>,
        handles: Vec<Arc<RecordingEndpoint>>,
    }

    impl HubModel {
        fn new() -> Self {
            Self { online: BTreeMap::new(), listed: BTreeMap::new(), handles: Vec::new() }
        }

        fn apply(&mut self, hub: &mut Hub<RecordingEndpoint>, op: &HubOp) {
            match op {
                HubOp::Attach { key, as_host, peers } => {
                    let address = key_address(*key);
                    let role = if *as_host { Role::Host } else { Role::Device };
                    let peer_addrs: Vec<Address> = peers.iter().map(|p| key_address(*p)).collect();
                    let ep = Arc::new(RecordingEndpoint {
                        address,
                        role,
                        messages: Mutex::new(Vec::new()),
                    });
                    let id = self.handles.len();
                    self.handles.push(ep.clone());

                    hub.attach(ep, &peer_addrs);

                    self.listed.remove(&address);
                    self.online.insert(address, (id, role));
                    if role == Role::Host {
                        self.listed.insert(address, peer_addrs.into_iter().collect());
                    }
                }
                HubOp::DetachCurrent { key } => {
                    let address = key_address(*key);
                    if let Some((id, _)) = self.online.remove(&address) {
                        self.listed.remove(&address);
                        let ep = self.handles[id].clone();
                        hub.detach(&ep);
                    }
                }
                HubOp::DetachStale { idx } => {
                    if let Some(ep) = self.handles.get(*idx) {
                        let is_current =
                            self.online.get(&ep.address).is_some_and(|(id, _)| *id == *idx);
                        if !is_current {
                            hub.detach(ep);
                        }
                    }
                }
                HubOp::SetPeers { key, peers } => {
                    let address = key_address(*key);
                    if let Some(&(id, Role::Host)) = self.online.get(&address) {
                        let peer_addrs: Vec<Address> =
                            peers.iter().map(|p| key_address(*p)).collect();
                        let ep = self.handles[id].clone();
                        hub.set_peers(&ep, &peer_addrs);
                        self.listed.insert(address, peer_addrs.into_iter().collect());
                    }
                }
                HubOp::SetPeersStale { idx, peers } => {
                    if let Some(ep) = self.handles.get(*idx) {
                        let is_current =
                            self.online.get(&ep.address).is_some_and(|(id, _)| *id == *idx);
                        if !is_current && ep.role == Role::Host {
                            let peer_addrs: Vec<Address> =
                                peers.iter().map(|p| key_address(*p)).collect();
                            hub.set_peers(ep, &peer_addrs);
                        }
                    }
                }
            }
        }

        fn expected_route(&self, from: Address, role: Role, to: Address) -> Option<usize> {
            let &(target_id, target_role) = self.online.get(&to)?;
            if target_role == role {
                return None;
            }
            let (host, device) = if role == Role::Host { (from, to) } else { (to, from) };
            self.listed.get(&host)?.contains(&device).then_some(target_id)
        }
    }

    fn parse_presence(msg: &str) -> Option<(Address, bool)> {
        let v: serde_json::Value = serde_json::from_str(msg).ok()?;
        if v.get("t")?.as_str()? != "presence" {
            return None;
        }
        let peer = Address::parse(v.get("peer")?.as_str()?.as_bytes())?;
        let online = v.get("online")?.as_bool()?;
        Some((peer, online))
    }

    fn check_routing_and_maps(
        hub: &Hub<RecordingEndpoint>,
        model: &HubModel,
    ) -> Result<(), String> {
        if hub.size() != model.online.len() {
            return Err(format!(
                "hub-size-mismatch: hub={} model={}",
                hub.size(),
                model.online.len()
            ));
        }

        for (&from, &(_, role)) in &model.online {
            for k in 0..KEYS {
                let to = key_address(k);
                let got = hub.route(from, role, &to);
                let want = model.expected_route(from, role, to);
                match (got, want) {
                    (Some(ep), Some(want_id)) => {
                        if !Arc::ptr_eq(ep, &model.handles[want_id]) {
                            return Err(format!("route-stale-handle: from={from:?} to={to:?}"));
                        }
                    }
                    (None, None) => {}
                    (g, w) => {
                        return Err(format!(
                            "route-mismatch: from={from:?} role={role:?} to={to:?} got={} want={}",
                            g.is_some(),
                            w.is_some()
                        ));
                    }
                }
            }
        }

        for (host, devices) in &hub.devices_of {
            if !hub.online.get(host).is_some_and(|e| e.role() == Role::Host) {
                return Err(format!("devices_of-non-host: {host:?}"));
            }
            for device in devices {
                if !hub.hosts_of.get(device).is_some_and(|hs| hs.contains(host)) {
                    return Err(format!(
                        "hosts_of-missing-inverse: host={host:?} device={device:?}"
                    ));
                }
            }
        }

        for (device, hosts) in &hub.hosts_of {
            if hosts.is_empty() {
                return Err(format!("hosts_of-empty-entry: device={device:?}"));
            }
            for host in hosts {
                if !hub.devices_of.get(host).is_some_and(|ds| ds.contains(device)) {
                    return Err(format!(
                        "devices_of-missing-inverse: host={host:?} device={device:?}"
                    ));
                }
            }
        }

        Ok(())
    }

    #[tear_pbt::test]
    fn hub_routing_and_inverse_maps_match_model() {
        property(r#gen::vec(gen_op(), 1..=25), |cx, ops| {
            let mut hub = Hub::default();
            let mut model = HubModel::new();
            let mut saw_role_flip = false;
            let mut last_role: BTreeMap<Address, Role> = BTreeMap::new();

            for op in &ops {
                if let HubOp::Attach { key, as_host, .. } = op {
                    let addr = key_address(*key);
                    let role = if *as_host { Role::Host } else { Role::Device };
                    if last_role.insert(addr, role).is_some_and(|prev| prev != role) {
                        saw_role_flip = true;
                    }
                }
                model.apply(&mut hub, op);
                if let Err(err) = check_routing_and_maps(&hub, &model) {
                    prop_assert!(false, "{err}");
                }
            }

            cx.collect(if saw_role_flip { "role-flip" } else { "same-role" });
        })
        .failure_dir("none")
        .check();
    }

    // known bug: hub-presence-does-not-alternate (ENG-1441)
    // Replay: PBT_REPLAY=tpbt1_VFBCVAEAule8LYQoadwSAAEAAAUAAQQAAAIAAAIAAQIAAAUAAAQAAQIAAQIAAQQAAAIAAQIAAAUAAQQAAAIAAAIAAAIADwAAEgEAEgIABQMBBAQCAwEEAQIFBwMGBgQHBQEJAwIJAgIMBQMNBAQOAwEQAV2mkNE cargo test hub::prop_tests::hub_presence_messages_strictly_alternate
    // Also fails when unlinking an offline device (host hears online:false without prior online:true).
    #[tear_pbt::test]
    #[ignore = "known bug: hub-presence-does-not-alternate (ENG-1441)"]
    fn hub_presence_messages_strictly_alternate() {
        property(r#gen::vec(gen_op(), 1..=25), |_cx, ops| {
            let mut hub = Hub::default();
            let mut model = HubModel::new();

            for op in &ops {
                model.apply(&mut hub, op);
            }

            for (id, ep) in model.handles.iter().enumerate() {
                let mut state: BTreeMap<Address, bool> = BTreeMap::new();
                for msg in ep.messages.lock().unwrap().iter() {
                    if let Some((peer, online)) = parse_presence(msg) {
                        let prev = state.get(&peer).copied().unwrap_or(false);
                        prop_assert_ne!(
                            online,
                            prev,
                            "presence-alternates: handle={id} ({:?} {:?}) peer={peer:?} got online={online} while prev={prev}",
                            ep.address,
                            ep.role
                        );
                        state.insert(peer, online);
                    }
                }
            }
        })
        .failure_dir("none")
        .check();
    }

    // known bug: hub-role-flip-missing-offline-presence (ENG-1441)
    // Replay: PBT_REPLAY=tpbt1_VFBCVAEAvtVGr0LB-vYSAAEAAAUAAAQAAQIAAQIAAgQAAAIAAQIAAAUAAgQAAAIAAAIAAQIAAAUAAgQAAQIAAAIAAAIADwAAEgEAEgIABwMBBgQCBQEEAwIEAgIHBQMIBAQJAwELAQIMBQMNBAQOAwEQAfE_LxI cargo test hub::prop_tests::hub_presence_view_matches_routability
    #[tear_pbt::test]
    #[ignore = "known bug: hub-role-flip-missing-offline-presence (ENG-1441)"]
    fn hub_presence_view_matches_routability() {
        property(r#gen::vec(gen_op(), 1..=25), |_cx, ops| {
            let mut hub = Hub::default();
            let mut model = HubModel::new();

            for op in &ops {
                model.apply(&mut hub, op);

                for (&addr, &(id, role)) in &model.online {
                    let mut view: BTreeMap<Address, bool> = BTreeMap::new();
                    for msg in model.handles[id].messages.lock().unwrap().iter() {
                        if let Some((peer, online)) = parse_presence(msg) {
                            view.insert(peer, online);
                        }
                    }

                    for k in 0..KEYS {
                        let peer = key_address(k);
                        let heard_online = view.get(&peer).copied().unwrap_or(false);
                        let can_route = hub.route(addr, role, &peer).is_some();
                        prop_assert_eq!(
                            heard_online,
                            can_route,
                            "presence-matches-route: handle={id} ({addr:?} {role:?}) peer={peer:?} heard_online={heard_online} can_route={can_route}"
                        );
                    }
                }
            }
        })
        .failure_dir("none")
        .check();
    }

    // Direct repro for known bug: hub-role-flip-missing-offline-presence (ENG-1441)
    #[test]
    #[ignore = "known bug: hub-role-flip-missing-offline-presence (ENG-1441)"]
    fn repro_device_replaced_by_host_never_notifies_listing_host_offline() {
        let mut hub = Hub::default();
        let host = Arc::new(RecordingEndpoint {
            address: key_address(0),
            role: Role::Host,
            messages: Mutex::new(Vec::new()),
        });
        let as_device = Arc::new(RecordingEndpoint {
            address: key_address(2),
            role: Role::Device,
            messages: Mutex::new(Vec::new()),
        });
        let as_host = Arc::new(RecordingEndpoint {
            address: key_address(2),
            role: Role::Host,
            messages: Mutex::new(Vec::new()),
        });

        hub.attach(host.clone(), &[as_device.address]);
        hub.attach(as_device.clone(), &[]);
        host.messages.lock().unwrap().clear();

        // Key 2 re-authenticates as a Host: it is no longer routable from `host`,
        // so `host` must hear presence(key 2, false).
        hub.attach(as_host, &[]);
        assert!(hub.route(host.address, Role::Host, &as_device.address).is_none());
        assert_eq!(*host.messages.lock().unwrap(), vec![presence(&as_device.address, false)]);
    }

    // Direct repro for known bug: hub-presence-does-not-alternate (ENG-1441)
    #[test]
    #[ignore = "known bug: hub-presence-does-not-alternate (ENG-1441)"]
    fn repro_unlinking_offline_device_sends_spurious_offline_presence() {
        let mut hub = Hub::default();
        let host = Arc::new(RecordingEndpoint {
            address: key_address(0),
            role: Role::Host,
            messages: Mutex::new(Vec::new()),
        });
        let offline_device = key_address(1);

        hub.attach(host.clone(), &[offline_device]);
        hub.set_peers(&host, &[]);

        // Device 1 was never online, so host never heard online:true and must not hear online:false.
        assert_eq!(*host.messages.lock().unwrap(), Vec::<String>::new());
    }
}
