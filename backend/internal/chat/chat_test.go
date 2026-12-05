package chat

import (
	"bytes"
	"testing"
	"time"

	"github.com/adhurjaty/friend-organizer/lexicons/bspoke"
)

func TestNewMessageRoundTripsCBOR(t *testing.T) {
	m := NewMessage("hi", "", time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC))
	if *m.Topic != DefaultTopic {
		t.Fatalf("topic = %q, want %q", *m.Topic, DefaultTopic)
	}
	var buf bytes.Buffer
	if err := m.MarshalCBOR(&buf); err != nil {
		t.Fatal(err)
	}
	var back bspoke.ChatMessage
	if err := back.UnmarshalCBOR(&buf); err != nil {
		t.Fatal(err)
	}
	if back.Text != "hi" || back.CreatedAt != "2026-12-05T00:00:00.000Z" || back.LexiconTypeID != "social.bspoke.chat.message" {
		t.Fatalf("round trip mismatch: %+v", back)
	}
}
