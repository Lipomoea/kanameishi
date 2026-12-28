use crate::model::{Filter, Input, Phase, WavePenalty};
use crate::travel::Point;

#[derive(Clone, Copy, Debug)]
pub struct Choice {
    pub phase: Phase,
    pub origin: f64,
    pub time: f64,
    pub distance: f64,
    pub rank: f64,
    pub weight: f64,
    pub duplicate: bool,
}

impl Default for Choice {
    fn default() -> Self {
        Self {
            phase: Phase::Low,
            origin: 0.0,
            time: 0.0,
            distance: 0.0,
            rank: 0.0,
            weight: 0.0,
            duplicate: false,
        }
    }
}

pub fn trigger_rank(rank: usize, len: usize, reliable: usize) -> f64 {
    let ratio = rank as f64 / len.max(reliable) as f64;
    if ratio <= 0.2 {
        1.0
    } else if ratio <= 0.4 {
        1.5 - ratio * 2.5
    } else if ratio <= 0.8 {
        0.9 - ratio
    } else {
        0.1
    }
}

#[derive(Default)]
pub struct Origins {
    entries: Vec<(f64, f64)>,
    weighted: f64,
    pub weight: f64,
}

impl Origins {
    pub fn add(&mut self, value: f64, weight: f64) {
        self.entries.push((value, weight));
        self.weight += weight;
        self.weighted += value * weight;
    }

    pub fn mean(&self) -> f64 {
        self.weighted / self.weight
    }

    pub fn residual(&self, mean: f64) -> f64 {
        self.entries
            .iter()
            .fold(0.0, |sum, (v, _)| sum + (v - mean).abs())
            / self.entries.len() as f64
    }

    pub fn rmse(&self, mean: f64) -> f64 {
        let sum = self.entries.iter().fold(0.0, |sum, (v, w)| {
            let diff = v - mean;
            sum + w * (diff * diff)
        });
        (sum / self.weight).sqrt() / 1000.0
    }

    pub fn select(&self, origins: [f64; 2], filter: Option<Filter>) -> Phase {
        let mean = self.mean();
        let [p, s] = origins.map(|v| (v - mean).abs());
        if let Some(f) = filter {
            if self.entries.len() >= f.count && p > f.minimum && s > f.minimum {
                let residual = self.residual(mean);
                if residual.is_finite() && residual > 0.0 {
                    let limit = (residual * f.ratio).max(f.minimum);
                    if p > limit && s > limit {
                        return Phase::Outlier;
                    }
                }
            }
        }
        if p <= s {
            Phase::P
        } else {
            Phase::S
        }
    }
}

pub fn wave_penalty(choices: &[Choice], config: WavePenalty, slope: f64) -> f64 {
    let (mut p, mut s) = (0_usize, 0_usize);
    for c in choices.iter().filter(|c| c.weight > 0.0) {
        match c.phase {
            Phase::P => p += 1,
            Phase::S => s += 1,
            _ => {}
        }
    }
    ((s as f64 / p.max(1) as f64 - config.threshold) * slope).clamp(0.0, config.max)
}

// One entry per station and phase. Keep insertion order even when the
// preferred pick changes, so sums round identically to the JS Map.
pub struct Selection {
    pub selected: Vec<usize>,
    pub stations: usize,
}

impl Selection {
    pub fn new(input: &Input, choices: &[Choice], origin: f64) -> Self {
        let mut positions = vec![[usize::MAX; 2]; input.station_count];
        let mut selected: Vec<usize> = Vec::new();
        let mut stations = 0;
        for (i, c) in choices.iter().enumerate() {
            if c.weight <= 0.0 || !c.phase.used() {
                continue;
            }
            let pick = &input.picks[i];
            let slots = &mut positions[pick.station];
            if *slots == [usize::MAX; 2] {
                stations += 1;
            }
            let slot = &mut slots[c.phase as usize];
            if *slot == usize::MAX {
                *slot = selected.len();
                selected.push(i);
            } else {
                let j = selected[*slot];
                let other = &input.picks[j];
                let diff = (c.origin - origin).abs() - (choices[j].origin - origin).abs();
                let better = if diff.abs() > input.profile.tie {
                    diff < 0.0
                } else if pick.strength != other.strength {
                    pick.strength > other.strength
                } else {
                    pick.order < other.order
                };
                if better {
                    selected[*slot] = i;
                }
            }
        }
        Self { selected, stations }
    }

    pub fn unexplained(&self, original: &[f64], total: f64, factor: f64) -> f64 {
        if total <= 0.0 {
            return 0.0;
        }
        let explained = self.selected.iter().fold(0.0, |s, &i| s + original[i]);
        (total - explained).max(0.0) / total * factor
    }
}

// Reference stations and penalty denominator always come from the full
// input, even when a branch has removed duplicate phases for its second fit.
pub fn inactive(input: &Input, center: Point, distances: &[f64]) -> f64 {
    if input.inactive.is_empty() || input.station_count == 0 {
        return 0.0;
    }
    let mut refs = vec![None; input.station_count];
    for (i, pick) in input.picks.iter().enumerate() {
        if pick.reference {
            refs[pick.station] = Some(distances[i]);
        }
    }
    let mut refs: Vec<_> = refs.into_iter().flatten().collect();
    let limit = if refs.is_empty() {
        distances.iter().copied().fold(f64::INFINITY, f64::min)
    } else {
        refs.sort_unstable_by(f64::total_cmp);
        let k = (refs.len() as f64 * input.profile.quantile).floor() as usize;
        refs[k.saturating_sub(1)]
    };
    let count = input
        .inactive
        .iter()
        .filter(|&&p| center.distance(p) <= limit)
        .count();
    count as f64 / input.station_count as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn residual_gates_and_ties() {
        let mut o = Origins::default();
        o.add(1000.0, 1.0);
        o.add(3000.0, 1.0);
        let filter = Some(Filter {
            count: 2,
            ratio: 2.0,
            minimum: 500.0,
        });
        assert_eq!(o.rmse(o.mean()), 1.0);
        assert_eq!(o.select([0.0, 4000.0], filter), Phase::P);
        assert_eq!(o.select([-1.0, 4001.0], filter), Phase::Outlier);
        assert_eq!(o.select([0.0, 2000.0], None), Phase::S);
    }

    #[test]
    fn trigger_rank_breaks() {
        assert_eq!(trigger_rank(20, 100, 100), 1.0);
        assert_eq!(trigger_rank(40, 50, 100), 0.5);
        assert_eq!(trigger_rank(81, 100, 100), 0.1);
    }
}
