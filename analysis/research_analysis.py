# %%
# ==============================================================================
# STEP 1: ENVIRONMENT SETUP & LIBRARIES
# ==============================================================================
# Required packages: pandas, numpy, scipy, matplotlib, seaborn
# Run the whole script:  python analysis/research_analysis.py
# Or run cell-by-cell in VS Code ("Run Cell" above each # %%).

from pathlib import Path
from itertools import combinations
import numpy as np
import pandas as pd
from scipy import stats
import matplotlib.pyplot as plt
import seaborn as sns

pd.set_option("display.max_columns", None)
pd.set_option("display.width", 120)
sns.set_theme(style="whitegrid", context="notebook")

# Resolve paths so it works both as a .py script and in a Jupyter/REPL cell
BASE_DIR = Path(__file__).resolve().parent if "__file__" in globals() else Path.cwd()
CSV_PATH = BASE_DIR / "Responses.csv"
if not CSV_PATH.exists() and (BASE_DIR / "analysis" / "Responses.csv").exists():
    BASE_DIR = BASE_DIR / "analysis"
    CSV_PATH = BASE_DIR / "Responses.csv"

OUT_DIR = BASE_DIR / "outputs"
OUT_DIR.mkdir(parents=True, exist_ok=True)

print(f"Step 1 OK | Input CSV: {CSV_PATH}")
print(f"Output folder: {OUT_DIR}")


# %%
# ==============================================================================
# STEP 2: LOAD DATA & DATA QUALITY CHECKS
# ==============================================================================
df = pd.read_csv(CSV_PATH)

print("\n" + "=" * 70)
print("STEP 2: DATA QUALITY & COMPLETENESS CHECK")
print("=" * 70)
print(f"Dataset shape (rows, columns): {df.shape}")
print(f"Duplicate participant_code count: {df['participant_code'].duplicated().sum()}")
print(f"Missing values across all columns: {int(df.isna().sum().sum())}")
print("\nanswered_count distribution:")
print(df["answered_count"].value_counts().sort_index())
print("\ndata_source distribution:")
print(df["data_source"].value_counts())


# %%
# ==============================================================================
# STEP 3: SCORING & FEATURE ENGINEERING (BINARY CODING 0/1 & DOMAIN SCORES)
# ==============================================================================
# In questionnaire v2.0.0, Q6-Q25 are scenario-based multiple-choice items.
# Option code == 1 is the correct threat identification; codes 2, 3, 4 are distractors.

DOMAINS = {
    "Phishing": ["Q6", "Q7", "Q8", "Q9", "Q10"],
    "Pretexting": ["Q11", "Q12", "Q13", "Q14", "Q15"],
    "Impersonation": ["Q16", "Q17", "Q18", "Q19", "Q20"],
    "Scams_Links": ["Q21", "Q22", "Q23", "Q24", "Q25"],
}

QUESTION_TITLES = {
    "Q6": "Q6: Email Phishing",
    "Q7": "Q7: SMS Smishing",
    "Q8": "Q8: Vishing (2FA Theft)",
    "Q9": "Q9: QR Quishing",
    "Q10": "Q10: Malware Attachment",
    "Q11": "Q11: Authority Pretext Call",
    "Q12": "Q12: Academic Crisis Call",
    "Q13": "Q13: Scholarship Advance-Fee",
    "Q14": "Q14: Remote Access Tech Scam",
    "Q15": "Q15: Fake Research ID Trap",
    "Q16": "Q16: Dean/Faculty Email Spoof",
    "Q17": "Q17: Hacked Classmate IG",
    "Q18": "Q18: Bank Spoof Call",
    "Q19": "Q19: Fake Student Union IG",
    "Q20": "Q20: Telecom Data SMS Spoof",
    "Q21": "Q21: E-Commerce Laptop Scam",
    "Q22": "Q22: Rental Deposit Scam",
    "Q23": "Q23: Fake Payment Gateway",
    "Q24": "Q24: Drive-by Download Link",
    "Q25": "Q25: Fake Internship Scam",
}

all_q_ids = [q for qs in DOMAINS.values() for q in qs]
correct_cols = [f"{q}_correct" for q in all_q_ids]

for q in all_q_ids:
    df[f"{q}_correct"] = (df[f"{q}_code"] == 1).astype(int)

# Domain scores (each out of 5) and percentage scores (0-100%)
domain_score_cols = []
domain_pct_cols = []
for domain_name, q_list in DOMAINS.items():
    score_col = f"{domain_name.lower()}_score"
    pct_col = f"{domain_name.lower()}_pct"
    df[score_col] = df[[f"{q}_correct" for q in q_list]].sum(axis=1)
    df[pct_col] = (df[score_col] / len(q_list)) * 100.0
    domain_score_cols.append(score_col)
    domain_pct_cols.append(pct_col)

# Overall threat identification score (out of 20) and susceptibility score
df["total_score"] = df[domain_score_cols].sum(axis=1)
df["overall_pct"] = (df["total_score"] / len(all_q_ids)) * 100.0
df["susceptibility_score"] = len(all_q_ids) - df["total_score"]

print("\n" + "=" * 70)
print("STEP 3: SCORING COMPLETE (SAMPLE OF FIRST 5 PARTICIPANTS)")
print("=" * 70)
print(df[["participant_code"] + domain_score_cols + ["total_score", "overall_pct"]].head())


# %%
# ==============================================================================
# STEP 4: DESCRIPTIVE STATISTICS (DEMOGRAPHICS, SCORES, ITEM DIFFICULTY)
# ==============================================================================
print("\n" + "=" * 70)
print("STEP 4A: DEMOGRAPHIC PROFILE (N = {})".format(len(df)))
print("=" * 70)

demo_cols = {
    "Q1_label": "Age Group (Q1)",
    "Q2_label": "Gender (Q2)",
    "Q3_label": "Year of Study (Q3)",
    "Q4_label": "Field of Study (Q4)",
}

demo_tables = []
for col, title in demo_cols.items():
    counts = df[col].value_counts()
    pcts = (df[col].value_counts(normalize=True) * 100).round(2)
    tbl = pd.DataFrame({"Variable": title, "Category": counts.index, "Count": counts.values, "Percent": pcts.values})
    demo_tables.append(tbl)
    print(f"\n--- {title} ---")
    print(tbl[["Category", "Count", "Percent"]].to_string(index=False))

demo_df = pd.concat(demo_tables, ignore_index=True)

print("\n" + "=" * 70)
print("STEP 4B: DOMAIN & OVERALL SCORE DESCRIPTIVE STATISTICS")
print("=" * 70)
summary_cols = domain_score_cols + domain_pct_cols + ["total_score", "overall_pct", "susceptibility_score"]
desc_stats = df[summary_cols].agg(["count", "mean", "std", "median", "min", "max"]).T
desc_stats["q1"] = df[summary_cols].quantile(0.25)
desc_stats["q3"] = df[summary_cols].quantile(0.75)
desc_stats["iqr"] = desc_stats["q3"] - desc_stats["q1"]
desc_stats = desc_stats.round(3)
print(desc_stats)

print("\n" + "=" * 70)
print("STEP 4C: ITEM-LEVEL DETECTION ACCURACY & TOP MISCONCEPTION (Q6-Q25)")
print("=" * 70)
item_rows = []
for domain_name, q_list in DOMAINS.items():
    for q in q_list:
        acc = df[f"{q}_correct"].mean() * 100.0
        wrong_df = df[df[f"{q}_correct"] == 0]
        if len(wrong_df) > 0:
            top_wrong_label = wrong_df[f"{q}_label"].value_counts().idxmax()
            top_wrong_n = int(wrong_df[f"{q}_label"].value_counts().max())
        else:
            top_wrong_label = "None"
            top_wrong_n = 0
        item_rows.append({
            "Question": q,
            "Scenario": QUESTION_TITLES[q],
            "Domain": domain_name,
            "Correct_Count": int(df[f"{q}_correct"].sum()),
            "Incorrect_Count": int((df[f"{q}_correct"] == 0).sum()),
            "Accuracy_Pct": round(acc, 2),
            "Most_Common_Distractor": top_wrong_label,
            "Distractor_Count": top_wrong_n,
        })

item_df = pd.DataFrame(item_rows).sort_values("Accuracy_Pct", ascending=True)
print(item_df[["Scenario", "Domain", "Correct_Count", "Accuracy_Pct", "Most_Common_Distractor", "Distractor_Count"]].to_string(index=False))


# %%
# ==============================================================================
# STEP 5: RELIABILITY (KR-20 / CRONBACH'S ALPHA) & NORMALITY TESTS
# ==============================================================================
def kr20_alpha(item_matrix: pd.DataFrame) -> float:
    """Compute KR-20 (equivalent to Cronbach's Alpha for binary 0/1 items)."""
    k = item_matrix.shape[1]
    if k < 2:
        return np.nan
    total_var = item_matrix.sum(axis=1).var(ddof=1)
    if total_var == 0:
        return np.nan
    item_var_sum = item_matrix.var(axis=0, ddof=1).sum()
    return float((k / (k - 1)) * (1.0 - item_var_sum / total_var))


print("\n" + "=" * 70)
print("STEP 5A: INTERNAL CONSISTENCY RELIABILITY (KR-20 / CRONBACH'S ALPHA)")
print("=" * 70)
print(f"Overall 20-item instrument KR-20: {kr20_alpha(df[correct_cols]):.4f}")
for domain_name, q_list in DOMAINS.items():
    d_cols = [f"{q}_correct" for q in q_list]
    print(f"  {domain_name:15s} (5 items): {kr20_alpha(df[d_cols]):.4f}")

print("\n" + "=" * 70)
print("STEP 5B: SHAPIRO-WILK NORMALITY TESTS")
print("=" * 70)
normality_rows = []
for col in domain_score_cols + ["total_score", "overall_pct"]:
    w_stat, p_val = stats.shapiro(df[col])
    is_normal = "Normal (p >= 0.05)" if p_val >= 0.05 else "Non-normal (p < 0.05)"
    normality_rows.append({"Variable": col, "Shapiro_W": round(w_stat, 4), "p_value": p_val, "Decision": is_normal})
normality_df = pd.DataFrame(normality_rows)
print(normality_df.to_string(index=False))


# %%
# ==============================================================================
# STEP 6: INFERENTIAL STATISTICS (GROUP COMPARISONS, CORRELATIONS, REGRESSION)
# ==============================================================================
print("\n" + "=" * 70)
print("STEP 6A: DOMAIN COMPARISON (FRIEDMAN TEST + WILCOXON POST-HOC)")
print("=" * 70)
friedman_stat, friedman_p = stats.friedmanchisquare(
    df["phishing_score"],
    df["pretexting_score"],
    df["impersonation_score"],
    df["scams_links_score"],
)
# Kendall's W effect size for Friedman test: W = chi2 / (N * (k - 1))
kendall_w = friedman_stat / (len(df) * (len(domain_score_cols) - 1))
print(f"Friedman Test: chi2 = {friedman_stat:.4f}, p = {friedman_p:.6g}, Kendall's W = {kendall_w:.4f}")

pairwise_rows = []
n_pairs = len(list(combinations(domain_score_cols, 2)))
for c1, c2 in combinations(domain_score_cols, 2):
    w_res = stats.wilcoxon(df[c1], df[c2])
    p_bonf = min(1.0, w_res.pvalue * n_pairs)
    pairwise_rows.append({
        "Domain_1": c1,
        "Domain_2": c2,
        "Mean_1": round(df[c1].mean(), 3),
        "Mean_2": round(df[c2].mean(), 3),
        "Wilcoxon_W": w_res.statistic,
        "p_raw": w_res.pvalue,
        "p_bonferroni": p_bonf,
        "Significant_0.05": p_bonf < 0.05,
    })
pairwise_domain_df = pd.DataFrame(pairwise_rows)
print("\nPairwise Wilcoxon Signed-Rank Post-Hoc (Bonferroni adjusted):")
print(pairwise_domain_df.to_string(index=False))


print("\n" + "=" * 70)
print("STEP 6B: DEMOGRAPHIC DIFFERENCES ON OVERALL ACCURACY (%)")
print("=" * 70)

# 1. Gender (Q2) - Mann-Whitney U + Independent t-test
male_scores = df.loc[df["Q2_label"] == "Male", "overall_pct"]
female_scores = df.loc[df["Q2_label"] == "Female", "overall_pct"]
u_stat, p_u = stats.mannwhitneyu(male_scores, female_scores, alternative="two-sided")
t_stat, p_t = stats.ttest_ind(male_scores, female_scores, equal_var=False)
# Rank-biserial correlation r = 1 - (2U)/(n1*n2)
r_rb = 1.0 - (2.0 * u_stat) / (len(male_scores) * len(female_scores))
print(
    f"Gender (Male n={len(male_scores)}, Mean={male_scores.mean():.2f}% vs "
    f"Female n={len(female_scores)}, Mean={female_scores.mean():.2f}%):"
)
print(f"  Mann-Whitney U = {u_stat:.2f}, p = {p_u:.6g}, rank-biserial r = {r_rb:.4f}")
print(f"  Welch's t-test = {t_stat:.4f}, p = {p_t:.6g}")

# 2. Age (Q1), Year of Study (Q3), Field of Study (Q4) - Kruskal-Wallis H + One-Way ANOVA
group_test_rows = []
for q_col, q_name in [("Q1_label", "Age Group (Q1)"), ("Q3_label", "Year of Study (Q3)"), ("Q4_label", "Field of Study (Q4)")]:
    grouped = df.groupby(q_col)["overall_pct"]
    group_arrays = [vals.values for _, vals in grouped]
    h_stat, p_kw = stats.kruskal(*group_arrays)
    f_stat, p_anova = stats.f_oneway(*group_arrays)
    # Epsilon-squared effect size for Kruskal-Wallis: (H - k + 1) / (N - k)
    k = len(group_arrays)
    eps_sq = (h_stat - k + 1) / (len(df) - k)
    group_test_rows.append({
        "Factor": q_name,
        "Groups_k": k,
        "Kruskal_H": round(h_stat, 4),
        "p_KW": p_kw,
        "Epsilon_sq": round(eps_sq, 4),
        "ANOVA_F": round(f_stat, 4),
        "p_ANOVA": p_anova,
    })
    print(f"\n--- {q_name} Breakdown ---")
    grp_summary = df.groupby(q_col)["overall_pct"].agg(["count", "mean", "std", "median"]).round(2)
    print(grp_summary.sort_values("mean", ascending=False))

group_tests_df = pd.DataFrame(group_test_rows)
print("\nSummary of Multi-Group Tests:")
print(group_tests_df.to_string(index=False))

# Post-hoc pairwise tests for Field of Study (Q4) if Kruskal-Wallis is significant
if group_tests_df.loc[group_tests_df["Factor"] == "Field of Study (Q4)", "p_KW"].iloc[0] < 0.05:
    fields = df["Q4_label"].unique()
    n_field_pairs = len(list(combinations(fields, 2)))
    field_posthoc = []
    for f1, f2 in combinations(fields, 2):
        g1 = df.loc[df["Q4_label"] == f1, "overall_pct"]
        g2 = df.loc[df["Q4_label"] == f2, "overall_pct"]
        u_f, p_f = stats.mannwhitneyu(g1, g2, alternative="two-sided")
        p_f_bonf = min(1.0, p_f * n_field_pairs)
        if p_f_bonf < 0.05:
            field_posthoc.append({
                "Field_1": f1,
                "Field_2": f2,
                "Mean_1": round(g1.mean(), 2),
                "Mean_2": round(g2.mean(), 2),
                "p_bonferroni": p_f_bonf,
            })
    print("\nSignificant Pairwise Field of Study Differences (Bonferroni p < 0.05):")
    if field_posthoc:
        print(pd.DataFrame(field_posthoc).to_string(index=False))
    else:
        print("  None survived full Bonferroni adjustment across all 28 pairs.")


print("\n" + "=" * 70)
print("STEP 6C: SPEARMAN CORRELATION MATRIX ACROSS THE 4 THREAT DOMAINS")
print("=" * 70)
corr_matrix = df[domain_score_cols].corr(method="spearman").round(4)
p_matrix = pd.DataFrame(np.ones((4, 4)), index=domain_score_cols, columns=domain_score_cols)
for i, c1 in enumerate(domain_score_cols):
    for j, c2 in enumerate(domain_score_cols):
        if i != j:
            _, p_matrix.iloc[i, j] = stats.spearmanr(df[c1], df[c2])
print("Spearman rho:")
print(corr_matrix)
print("\np-values:")
print(p_matrix.round(6))


print("\n" + "=" * 70)
print("STEP 6D: MULTIPLE LINEAR REGRESSION (DEMOGRAPHICS -> OVERALL ACCURACY %)")
print("=" * 70)
# Dummy-encode categorical demographics (reference: Age 18-20, Male, 1st year, Computing/IT)
X_df = pd.DataFrame(index=df.index)
X_df["Intercept"] = 1.0
X_df["Age_21_23"] = (df["Q1_code"] == 2).astype(float)
X_df["Age_24_26"] = (df["Q1_code"] == 3).astype(float)
X_df["Age_27_plus"] = (df["Q1_code"] == 4).astype(float)
X_df["Female"] = (df["Q2_code"] == 2).astype(float)
X_df["Year_2"] = (df["Q3_code"] == 2).astype(float)
X_df["Year_3"] = (df["Q3_code"] == 3).astype(float)
X_df["Year_4_plus"] = (df["Q3_code"] == 4).astype(float)
X_df["Non_Computing_Field"] = (df["Q4_code"] != 2).astype(float)  # Q4_code==2 is Computing / IT

X = X_df.values
y = df["overall_pct"].values
n_obs, n_params = X.shape
df_resid = n_obs - n_params

beta, *_ = np.linalg.lstsq(X, y, rcond=None)
y_hat = X @ beta
resid = y - y_hat
sse = float(np.sum(resid ** 2))
sst = float(np.sum((y - y.mean()) ** 2))
r2 = 1.0 - sse / sst
adj_r2 = 1.0 - (1.0 - r2) * (n_obs - 1) / df_resid
mse = sse / df_resid
msr = (sst - sse) / (n_params - 1)
f_model = msr / mse
p_model = float(stats.f.sf(f_model, n_params - 1, df_resid))

cov_beta = mse * np.linalg.pinv(X.T @ X)
se_beta = np.sqrt(np.diag(cov_beta))
t_vals = beta / se_beta
p_vals = 2.0 * stats.t.sf(np.abs(t_vals), df_resid)

reg_table = pd.DataFrame({
    "Predictor": X_df.columns,
    "B": np.round(beta, 3),
    "SE": np.round(se_beta, 3),
    "t": np.round(t_vals, 3),
    "p_value": p_vals,
    "Significant_0.05": p_vals < 0.05,
})
print(f"Model Fit: R2 = {r2:.4f}, Adjusted R2 = {adj_r2:.4f}, F({n_params-1}, {df_resid}) = {f_model:.3f}, p = {p_model:.6g}")
print(reg_table.to_string(index=False))


# %%
# ==============================================================================
# STEP 7: DATA VISUALIZATIONS (HIGH-RES 300 DPI CHARTS)
# ==============================================================================
print("\n" + "=" * 70)
print("STEP 7: GENERATING CHARTS IN outputs/")
print("=" * 70)

# Chart 1: Demographic Overview (2x2)
fig, axes = plt.subplots(2, 2, figsize=(13, 9))
demo_plot_specs = [
    ("Q1_label", "Age Group (Q1)", axes[0, 0]),
    ("Q2_label", "Gender (Q2)", axes[0, 1]),
    ("Q3_label", "Year of Study (Q3)", axes[1, 0]),
    ("Q4_label", "Field of Study (Q4)", axes[1, 1]),
]
for col, title, ax in demo_plot_specs:
    vc = df[col].value_counts()
    sns.barplot(x=vc.values, y=vc.index, ax=ax, color="#3b82f6")
    ax.set_title(title, fontweight="bold")
    ax.set_xlabel("Participants (n)")
    ax.set_ylabel("")
    for bar, count in zip(ax.patches, vc.values):
        ax.text(count + 1.5, bar.get_y() + bar.get_height() / 2, f"{count} ({count/len(df)*100:.1f}%)", va="center", fontsize=9)
    ax.set_xlim(0, vc.values.max() * 1.25)
plt.suptitle("Participant Demographic Profile (N = 300)", fontsize=14, fontweight="bold")
plt.tight_layout()
plt.savefig(OUT_DIR / "01_demographics.png", dpi=300)
plt.close()

# Chart 2: Domain Scores Boxplot
domain_melt = df[domain_pct_cols].rename(columns={
    "phishing_pct": "Phishing (Q6-Q10)",
    "pretexting_pct": "Pretexting (Q11-Q15)",
    "impersonation_pct": "Impersonation (Q16-Q20)",
    "scams_links_pct": "Scams & Links (Q21-Q25)",
}).melt(var_name="Domain", value_name="Accuracy (%)")

plt.figure(figsize=(9, 5.5))
sns.boxplot(data=domain_melt, x="Domain", y="Accuracy (%)", showmeans=True,
            meanprops={"marker": "D", "markerfacecolor": "white", "markeredgecolor": "black", "markersize": 7})
plt.title("Threat Identification Accuracy Across Social Engineering Domains (N = 300)", fontweight="bold")
plt.ylabel("Detection Accuracy (%)")
plt.xlabel("")
plt.ylim(-5, 108)
plt.tight_layout()
plt.savefig(OUT_DIR / "02_domain_scores_boxplot.png", dpi=300)
plt.close()

# Chart 3: Item-level Detection Accuracy (Q6-Q25)
plt.figure(figsize=(10, 8))
item_sorted = item_df.sort_values("Accuracy_Pct", ascending=True)
sns.barplot(data=item_sorted, x="Accuracy_Pct", y="Scenario", hue="Domain", dodge=False)
plt.axvline(item_sorted["Accuracy_Pct"].mean(), color="black", linestyle="--", linewidth=1, label=f"Mean ({item_sorted['Accuracy_Pct'].mean():.1f}%)")
plt.title("Scenario-Level Threat Identification Accuracy (Q6-Q25)", fontweight="bold")
plt.xlabel("Correct Identification Rate (%)")
plt.ylabel("")
plt.xlim(0, 100)
plt.legend(loc="lower right")
plt.tight_layout()
plt.savefig(OUT_DIR / "03_item_accuracy.png", dpi=300)
plt.close()

# Chart 4: Overall Accuracy by Field of Study (Q4)
plt.figure(figsize=(10, 5.5))
field_order = df.groupby("Q4_label")["overall_pct"].mean().sort_values(ascending=False).index
sns.barplot(data=df, x="overall_pct", y="Q4_label", order=field_order, errorbar=("ci", 95), color="#0ea5e9")
plt.title("Overall Threat Detection Accuracy by Field of Study (Mean & 95% CI)", fontweight="bold")
plt.xlabel("Overall Accuracy (%)")
plt.ylabel("")
plt.xlim(0, 100)
plt.tight_layout()
plt.savefig(OUT_DIR / "04_accuracy_by_field.png", dpi=300)
plt.close()

# Chart 5: Domain Spearman Correlation Heatmap
plt.figure(figsize=(7, 5.5))
sns.heatmap(corr_matrix, annot=True, fmt=".3f", cmap="Blues", vmin=0, vmax=1, square=True)
plt.title("Spearman Correlation Across Threat Domains", fontweight="bold")
plt.tight_layout()
plt.savefig(OUT_DIR / "05_domain_correlation_heatmap.png", dpi=300)
plt.close()

print("Saved 5 charts to:", OUT_DIR)


# %%
# ==============================================================================
# STEP 8: EXPORT ALL TABLES & SCORED DATASET TO CSV
# ==============================================================================
df.to_csv(OUT_DIR / "scored_responses.csv", index=False)
demo_df.to_csv(OUT_DIR / "table_1_demographics.csv", index=False)
desc_stats.to_csv(OUT_DIR / "table_2_descriptive_scores.csv")
item_df.to_csv(OUT_DIR / "table_3_item_accuracy.csv", index=False)
normality_df.to_csv(OUT_DIR / "table_4_normality_tests.csv", index=False)
pairwise_domain_df.to_csv(OUT_DIR / "table_5_domain_posthoc.csv", index=False)
group_tests_df.to_csv(OUT_DIR / "table_6_demographic_group_tests.csv", index=False)
corr_matrix.to_csv(OUT_DIR / "table_7_domain_correlations.csv")
reg_table.to_csv(OUT_DIR / "table_8_regression_results.csv", index=False)

print("\n" + "=" * 70)
print("STEP 8: ALL TABLES EXPORTED SUCCESSFULLY!")
print("=" * 70)
for p in sorted(OUT_DIR.iterdir()):
    print(" -", p.name)
