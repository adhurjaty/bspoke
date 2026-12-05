// Package chat builds bspoke chat records using the generated lexicon types.
package chat

import (
	"time"

	"github.com/adhurjaty/friend-organizer/lexicons/bspoke"
)

// DefaultTopic is the topic messages land in when none is given.
const DefaultTopic = "general"

// NewMessage returns a social.bspoke.chat.message record.
func NewMessage(text, topic string, now time.Time) *bspoke.ChatMessage {
	if topic == "" {
		topic = DefaultTopic
	}
	return &bspoke.ChatMessage{
		LexiconTypeID: "social.bspoke.chat.message",
		Text:          text,
		Topic:         &topic,
		CreatedAt:     now.UTC().Format("2006-01-02T15:04:05.000Z"),
	}
}
