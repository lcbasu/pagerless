package orchestration

import (
	"fmt"

	"go.temporal.io/sdk/client"
)

// Dial connects to Temporal. client.Dial is lazy: the first call proves reachability.
func Dial(address string) (client.Client, error) {
	c, err := client.Dial(client.Options{
		HostPort:  address,
		Namespace: "shop",
	})
	if err != nil {
		return nil, fmt.Errorf("orchestration: dial temporal at %s: %w", address, err)
	}
	return c, nil
}
