// Package evalcases holds labelled examples for the entity-gap evaluation (not schedules).
package evalcases

// Case is one labelled example.
type Case struct {
	ID       string
	Expected bool
}

// Cases are the examples.
var Cases = []Case{
	{ID: "correct_exact", Expected: true},
	{ID: "wrong_category_swap", Expected: false},
}
