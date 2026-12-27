//! Tiny deterministic PRNG so simulation tests reproduce exactly and the
//! engine needs no external random crate.

#[derive(Debug, Clone)]
pub struct Rng {
    state: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        let state = if seed == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            seed
        };
        Self { state }
    }

    pub fn next_u64(&mut self) -> u64 {
        // splitmix64: small, fast and statistically solid for gameplay choices.
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform float in `[0, 1)`.
    pub fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    pub fn range_f64(&mut self, min: f64, max: f64) -> f64 {
        if max <= min {
            min
        } else {
            min + self.next_f64() * (max - min)
        }
    }

    /// Uniform integer in `[0, n)`.
    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next_u64() % n as u64) as usize
        }
    }

    pub fn chance(&mut self, probability: f64) -> bool {
        self.next_f64() < probability
    }

    /// Pick a random element, avoiding `avoid` when there is another option.
    pub fn pick<'a, T>(&mut self, items: &'a [T], avoid: Option<&T>) -> Option<&'a T>
    where
        T: PartialEq,
    {
        if items.is_empty() {
            return None;
        }
        if items.len() == 1 {
            return Some(&items[0]);
        }
        if let Some(avoid) = avoid {
            for _ in 0..8 {
                let item = &items[self.below(items.len())];
                if item != avoid {
                    return Some(item);
                }
            }
            let first = &items[0];
            if first == avoid {
                return Some(&items[1]);
            }
            return Some(first);
        }
        Some(&items[self.below(items.len())])
    }

    pub fn pick_owned(&mut self, items: &[String], avoid: Option<&str>) -> Option<String> {
        if items.is_empty() {
            return None;
        }
        let avoid_owned = avoid.map(str::to_owned);
        self.pick(items, avoid_owned.as_ref()).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_for_same_seed() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..20 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
    }

    #[test]
    fn floats_stay_in_range() {
        let mut rng = Rng::new(7);
        for _ in 0..1000 {
            let f = rng.next_f64();
            assert!((0.0..1.0).contains(&f));
            let r = rng.range_f64(-5.0, 5.0);
            assert!((-5.0..5.0).contains(&r));
        }
    }

    #[test]
    fn pick_avoids_previous_when_possible() {
        let mut rng = Rng::new(3);
        let items = vec!["a".to_owned(), "b".to_owned(), "c".to_owned()];
        for _ in 0..50 {
            assert_ne!(rng.pick_owned(&items, Some("a")).unwrap(), "a");
        }
    }
}
