//! Network address ranges (`203.0.113.7`, `10.0.0.0/8`, `2001:db8::/32`) for the gateways
//! exempt from the per-address socket cap (README.md: Limits).

use std::net::IpAddr;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AddressRange {
    network: IpAddr,
    prefix: u8,
}

impl AddressRange {
    /// An address alone is a range of one; a set host bit (`10.0.0.1/8`) is refused as a typo.
    pub fn parse(text: &str) -> Result<Self, String> {
        let text = text.trim();
        let (address, prefix) = match text.split_once('/') {
            Some((address, prefix)) => (address, Some(prefix)),
            None => (text, None),
        };
        let network: IpAddr = address
            .parse::<IpAddr>()
            .map_err(|_| format!("{text:?} is not an address or CIDR range"))?
            .to_canonical();
        let width = bits(network);

        let prefix = match prefix {
            None => width,
            Some(prefix) => prefix
                .parse::<u8>()
                .ok()
                .filter(|prefix| *prefix <= width)
                .ok_or_else(|| format!("{text:?} has a prefix outside 0–{width}"))?,
        };

        if mask(network, prefix) != network {
            return Err(format!("{text:?} has bits set past its prefix"));
        }

        Ok(Self { network, prefix })
    }

    pub fn contains(&self, address: IpAddr) -> bool {
        let address = address.to_canonical();

        match (self.network, address) {
            (IpAddr::V4(_), IpAddr::V4(_)) | (IpAddr::V6(_), IpAddr::V6(_)) => {
                mask(address, self.prefix) == self.network
            }
            _ => false,
        }
    }
}

/// Parses a comma-separated list; blanks between commas are skipped.
pub fn parse_list(text: &str) -> Result<Vec<AddressRange>, String> {
    text.split(',').filter(|item| !item.trim().is_empty()).map(AddressRange::parse).collect()
}

fn bits(address: IpAddr) -> u8 {
    if address.is_ipv4() { 32 } else { 128 }
}

fn mask(address: IpAddr, prefix: u8) -> IpAddr {
    match address {
        IpAddr::V4(v4) => {
            let keep = u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0);
            IpAddr::V4((u32::from(v4) & keep).into())
        }
        IpAddr::V6(v6) => {
            let keep = u128::MAX.checked_shl(128 - u32::from(prefix)).unwrap_or(0);
            IpAddr::V6((u128::from(v6) & keep).into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[test]
    fn a_range_holds_the_addresses_under_its_prefix_and_no_others() {
        let v4 = AddressRange::parse("10.1.0.0/16").unwrap();
        let v6 = AddressRange::parse("2001:db8::/32").unwrap();
        let one = AddressRange::parse("203.0.113.7").unwrap();
        let all = AddressRange::parse("0.0.0.0/0").unwrap();

        assert!(v4.contains(ip("10.1.255.3")) && !v4.contains(ip("10.2.0.1")));
        assert!(v6.contains(ip("2001:db8:ffff::1")) && !v6.contains(ip("2001:db9::1")));
        assert!(one.contains(ip("203.0.113.7")) && !one.contains(ip("203.0.113.8")));
        assert!(all.contains(ip("198.51.100.1")) && !all.contains(ip("::1")));
    }

    #[test]
    fn an_ipv4_peer_seen_through_an_ipv6_socket_matches_its_ipv4_range() {
        let range = AddressRange::parse("203.0.113.0/24").unwrap();

        assert!(range.contains(ip("::ffff:203.0.113.9")));
        assert!(AddressRange::parse("::ffff:203.0.113.9").unwrap().contains(ip("203.0.113.9")));
    }

    #[test]
    fn a_list_skips_blanks_and_refuses_what_is_not_a_range() {
        assert_eq!(parse_list(" 10.0.0.0/8, ,::1 ").unwrap().len(), 2);
        assert_eq!(parse_list("").unwrap(), []);

        for bad in ["relay.lux.dev", "10.0.0.0/33", "::/129", "10.0.0.1/8", "10.0.0.0/x"] {
            assert!(parse_list(bad).is_err(), "{bad}");
        }
    }
}
