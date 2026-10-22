package main

import (
	"net/http"

	"github.com/acme/shopapi/internal/handler"
	"github.com/acme/shopapi/internal/temporalclient"
	"github.com/gin-gonic/gin"
)

// newRouter builds the API. Middleware order matters: Gin applies Use only to routes
// registered after it.
func newRouter() *gin.Engine {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	// Outermost, BEFORE Recovery, so its post-handler check sees the final
	// status (including the 500 Recovery writes after catching a panic).
	r.Use(handler.ServerErrorLogger())
	// Our own Recovery: logs the stack and writes a JSON 500.
	r.Use(handler.Recovery())
	r.Use(handler.SecurityHeaders())
	r.Use(handler.BodyLimit(
		1 << 20,
	))

	r.NoRoute(func(c *gin.Context) {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
	})
	r.GET("/healthz", func(c *gin.Context) { c.String(http.StatusOK, "ok") })

	v1 := r.Group("/v1")
	{
		v1.POST("/orders", createOrder)
		v1.GET("/orders/:id", getOrder)
		v1.PUT("/agents/:id/schedule", func(c *gin.Context) {
			_ = temporalclient.UpsertSchedule(c, c.Param("id"), c.Query("cron"))
			c.Status(http.StatusNoContent)
		})
	}
	return r
}

func createOrder(c *gin.Context) { c.JSON(http.StatusCreated, gin.H{"id": "ord_1"}) }

func getOrder(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"id": c.Param("id")}) }
