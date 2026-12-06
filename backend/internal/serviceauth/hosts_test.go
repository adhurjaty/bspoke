package serviceauth

import "testing"

func TestBlueskyHosted(t *testing.T) {
	for url, want := range map[string]bool{
		"https://bsky.social":                            true,
		"https://morel.us-east.host.bsky.network":        true,
		"https://chalciporus.us-west.host.bsky.network/": true,
		"https://pds.bspoke.social":                      false,
		"https://bsky.social.example.com":                false,
		"https://notbsky.network":                        false,
		"":                                               false,
		"not a url":                                      false,
	} {
		if got := BlueskyHosted(url); got != want {
			t.Errorf("BlueskyHosted(%q) = %v, want %v", url, got, want)
		}
	}
}
