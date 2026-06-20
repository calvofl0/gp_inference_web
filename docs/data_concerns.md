# Questions about the Data and Models

This document summarises questions that arose during analysis of the trained
GP models, based on inspection of kernel hyperparameters (effective length
scales) and general physiological knowledge. These are open questions to
raise with the researchers — not conclusions about the data or study design.

---

## General questions (affecting all models)

### 1. Cross-sectional vs longitudinal data

The training data appears to be cross-sectional (one measurement per
individual). If so, the model learns to predict HbMass or PV from
between-individual variation in blood parameters. This is different from
predicting within-individual changes over time (e.g. due to training,
altitude, or doping).

**Question**: Is the goal to predict an individual's absolute HbMass/PV
from a single blood draw, or to detect deviations from that individual's
own baseline? If the latter, is there longitudinal data available (repeated
measurements per person)?

### 2. Purpose of the predictions

The choice of predictors and the interpretation of model outputs depends
heavily on the intended use case.

**Question**: What is the primary application of these models — clinical
reference values, athletic monitoring, research, or something else?

### 3. IRF as a consistent predictor

The Immature Reticulocyte Fraction (IRF) appears as an informative predictor
across all four models, which is physiologically coherent — IRF is a direct
marker of erythropoietic activity and is used in anti-doping biological
passport programmes.

**Question**: Was IRF included deliberately as a doping-sensitive marker, or
did it emerge from the data? Are there other markers from the biological
passport (e.g. OFF-score, haemoglobin concentration corrected for altitude)
that were considered but not included?

### 4. Standardisation of measurement conditions

Blood parameters can vary substantially with hydration status, time of day,
posture, and recent exercise. HCT and HGB in particular are sensitive to
plasma volume shifts from hydration.

**Question**: Were measurements taken under standardised conditions (fasting,
resting, morning, specific hydration protocol)? If not, condition variability
could inflate the noise estimates.

---

## Model-specific questions

### hbmass_women — high noise, dominant anthropometrics

The `hbmass_women` model shows a noise standard deviation (`sigma`) roughly
20× larger than `hbmass_men`, and the two most informative predictors (Height
and Age) have effective length scales near zero, while most blood parameters
have very large effective length scales.

**Question**: Is the high noise in women's HbMass a known phenomenon, or
might it reflect unmeasured confounders? Specifically:

- **Menstrual cycle phase**: HbMass is known to vary by ~3–5% across the
  menstrual cycle, and several CBC parameters (HGB, HCT, RBC, PLT) also vary
  with cycle phase. If cycle phase was not recorded, this would appear as
  unexplained variance in the model.
- **Oral contraceptive use**: Women on hormonal contraceptives have a
  different haematological profile and suppressed cycle variation. Was OC use
  recorded and controlled for?
- **Iron status**: Chronic menstrual blood loss can deplete iron stores and
  suppress erythropoiesis. Was ferritin or iron status measured?

### hbmass_women — Weight_kg at the boundary

`Weight_kg` has an effective length scale of 0.40 in `hbmass_women` (moderate
influence), but does not appear as a primary predictor in `hbmass_men`.

**Question**: Is the sex difference in the role of body weight physiologically
expected for HbMass prediction, or might it reflect a difference in the
composition or range of the training samples?

### pv_men — HCT and HGB as predictors

HCT and HGB appear as informative predictors for plasma volume in men
(effective length scales ~3 and ~4). Since HCT is defined as the ratio of
red cell volume to total blood volume, and plasma volume = total blood volume
− red cell volume, there is a near-mathematical relationship between HCT and
PV. Similarly, HGB concentration is directly related to total blood volume.

**Question**: Does the inclusion of HCT and HGB in the PV model reflect a
genuine predictive relationship, or a mathematical dependency? If measurements
were taken under varying hydration conditions, this dependency could make the
model appear more accurate than it generalises in practice.

### Sex as a moderator vs proxy

Separate models are trained for men and women. An alternative would be a
single model with sex as an additional binary predictor. Separate models are
justified if sex moderates the relationship between blood parameters and
HbMass/PV (i.e. the same blood picture means different things in men vs
women). A single model is justified if blood parameters already fully capture
the relevant sex-related biological variation.

**Question**: Was a joint model tested? If so, how did it compare in
cross-validated prediction error? The most informative predictors differ
noticeably between men and women models (e.g. PLT/NEUT dominant in men,
PDW/HCT in women for HbMass), which suggests genuine interaction effects —
but this could also reflect differences in training data distributions.

### pv_women — Weight_kg not informative

`Weight_kg` is among the top three predictors in `pv_men` (effective length
scale 0.17) but does not appear in the top predictors for `pv_women`.

**Question**: Is the absence of weight as a PV predictor in women
physiologically expected, or might it reflect a narrower range of body
weights in the women's training sample?
