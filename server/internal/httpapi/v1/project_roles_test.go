package v1

import (
	"testing"
)

// **評価の権限はエージェントのトークンに付けられない**（Design.md 6.4.3、DbDesign.md 6.36）。
// 許可リスト（既定＋足せる権限）に入れていないことを、発行の検証で確かめる。
func TestAgentScopesRejectContributionView(t *testing.T) {
	if agentAllowedScopes()["contribution.view"] {
		t.Fatal("contribution.view がエージェントの許可リストに入っている")
	}
	if _, e := resolveAgentScopes([]string{"agent.run", "contribution.view"}); e == nil {
		t.Fatal("contribution.view を含むスコープで発行できてしまう")
	}
	// **計画の土台（削除を含む）もエージェントには渡さない**（0072 の判断を保つ）。
	if agentAllowedScopes()["project.planning.manage"] {
		t.Error("project.planning.manage がエージェントの許可リストに入っている")
	}
}
