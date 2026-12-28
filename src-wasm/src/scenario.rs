use crate::model::{Input, Phase, Stage};
use crate::scoring::{trigger_rank, Choice, Origins};

#[derive(Clone, Copy)]
pub struct Arrival {
    pub distance: f64,
    pub times: [f64; 2],
}

#[derive(Clone, Copy)]
pub struct Scenario {
    pub first: Phase,
    // None means the PREV path. Its filter level stays fixed across positions.
    pub last: Option<Phase>,
    pub stage: Option<Stage>,
}

impl Scenario {
    pub fn level(self) -> usize {
        self.stage.map_or(0, |s| s.level)
    }
}

// Index all buffers by the original pick index, including on a duplicate refit.
pub struct Subset {
    pub weights: Vec<f64>,
    ranks: Vec<f64>,
    order: Vec<usize>,
    anchors: Option<[usize; 2]>,
    weighted: usize,
}

impl Subset {
    pub fn new(input: &Input, excluded: &[bool]) -> Self {
        let ids: Vec<_> = (0..input.picks.len()).filter(|&i| !excluded[i]).collect();
        let mut weights = vec![0.0; input.picks.len()];
        let mut ranks = weights.clone();
        let mut seen = vec![false; input.station_count];
        for (k, &i) in ids.iter().enumerate() {
            let pick = &input.picks[i];
            seen[pick.station] = true;
            ranks[i] = trigger_rank(k + 1, ids.len(), input.profile.reliable);
            weights[i] = pick.weight * ranks[i];
        }
        let weighted = weights.iter().filter(|&&w| w > 0.0).count();
        let anchors = if seen.into_iter().filter(|&x| x).count() >= input.profile.min_stations {
            anchors(&ids, &weights)
        } else {
            None
        };
        let mid = (ids.len() - 1) / 2;
        let mut order = Vec::with_capacity(ids.len());
        order.push(ids[mid]);
        for offset in 1..ids.len() {
            if mid + offset < ids.len() {
                order.push(ids[mid + offset]);
            }
            if offset <= mid {
                order.push(ids[mid - offset]);
            }
        }
        Self {
            weights,
            ranks,
            order,
            anchors,
            weighted,
        }
    }

    fn inherited<'a>(
        &'a self,
        input: &'a Input,
        first: Phase,
    ) -> impl Iterator<Item = (usize, Phase)> + 'a {
        self.order.iter().filter_map(move |&i| {
            if self.weights[i] <= 0.0 {
                return None;
            }
            input.picks[i].previous[first as usize].map(|wave| (i, wave))
        })
    }

    pub fn scenarios(&self, input: &Input, first: Phase) -> Vec<Scenario> {
        let mut paths = Vec::new();
        for last in [Phase::P, Phase::S] {
            paths.push(Scenario {
                first,
                last: Some(last),
                stage: None,
            });
        }
        let count = self.inherited(input, first).count();
        if count > 0 {
            for &stage in &input.profile.stages {
                if count >= stage.filter.count {
                    paths.push(Scenario {
                        first,
                        last: None,
                        stage: Some(stage),
                    });
                }
            }
            paths.push(Scenario {
                first,
                last: None,
                stage: None,
            });
        }
        paths
    }

    pub fn classify(
        &self,
        input: &Input,
        path: Scenario,
        arrivals: &[Arrival],
    ) -> Option<(Vec<Choice>, Origins)> {
        let mut choices = vec![Choice::default(); input.picks.len()];
        let mut origins = Origins::default();
        let options = |i: usize| arrivals[i].times.map(|t| input.picks[i].stamp - t);
        let add = |choices: &mut [Choice], i: usize, phase: Phase, entries: &mut Origins| {
            let mut c = Choice {
                phase,
                distance: arrivals[i].distance,
                rank: self.ranks[i],
                ..Choice::default()
            };
            if phase.used() {
                c.weight = self.weights[i];
                c.time = arrivals[i].times[phase as usize];
                c.origin = input.picks[i].stamp - c.time;
                entries.add(c.origin, c.weight);
            }
            choices[i] = c;
        };
        let filter = if let Some(last) = path.last {
            let [a, b] = self.anchors?;
            add(&mut choices, a, path.first, &mut origins);
            add(&mut choices, b, last, &mut origins);
            Some(input.profile.greedy)
        } else {
            // Inherited outliers are reconsidered by the second, middle-out pass.
            let inherited: Vec<_> = self.inherited(input, path.first).collect();
            let gate = if let Some(stage) = path.stage {
                if inherited.len() < stage.filter.count {
                    return None;
                }
                let mut original = Origins::default();
                for &(i, phase) in &inherited {
                    original.add(options(i)[phase as usize], self.weights[i]);
                }
                let mean = original.mean();
                let residual = original.residual(mean);
                if !residual.is_finite() || residual <= 0.0 || residual > stage.max_mean {
                    return None;
                }
                Some((
                    mean,
                    (residual * stage.filter.ratio).max(stage.filter.minimum),
                ))
            } else {
                None
            };
            let mut remaining = 0;
            for (i, phase) in inherited {
                if let Some((mean, threshold)) = gate {
                    if (options(i)[phase as usize] - mean).abs() > threshold {
                        continue;
                    }
                }
                add(&mut choices, i, phase, &mut origins);
                remaining += 1;
            }
            if remaining == 0 {
                return None;
            }
            if let Some(stage) = path.stage {
                if remaining < stage.filter.count
                    || (remaining as f64) < self.weighted as f64 * stage.retain
                {
                    return None;
                }
            }
            path.stage.map(|s| s.filter)
        };
        // A positive rank marks a previously assigned anchor/inherited pick.
        for &i in &self.order {
            if choices[i].rank != 0.0 {
                continue;
            }
            let phase = if self.weights[i] <= 0.0 {
                Phase::Low
            } else {
                origins.select(options(i), filter)
            };
            add(&mut choices, i, phase, &mut origins);
        }
        Some((choices, origins))
    }
}

fn anchors(ids: &[usize], weights: &[f64]) -> Option<[usize; 2]> {
    let lo = (ids.len() - 1).div_ceil(4);
    let hi = (ids.len() - 1) * 3 / 4;
    let find = |preferred: usize, used: Option<usize>, reverse: bool| {
        let valid = |&i: &usize| Some(ids[i]) != used && weights[ids[i]] > 0.0;
        let mut range = lo..=hi;
        let middle = if reverse {
            range.rev().find(valid)
        } else {
            range.find(valid)
        };
        middle
            .or_else(|| {
                (1..ids.len())
                    .flat_map(|offset| {
                        [preferred.checked_sub(offset), Some(preferred + offset)]
                            .into_iter()
                            .flatten()
                    })
                    .filter(|&i| i < ids.len())
                    .find(valid)
            })
            .map(|i| ids[i])
    };
    let a = find(lo, None, false)?;
    let b = find(hi, Some(a), true)?;
    Some([a, b])
}
