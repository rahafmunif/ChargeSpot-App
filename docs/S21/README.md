\# S21 - Scalability and Concurrency Testing



\## Objective



Evaluate ChargeSpot reporting scalability, database

performance, and concurrent reservation handling.



\## Test Results



\- Reporting scalability: PASS

\- Processing 100,000 synthetic records: PASS

\- Database query with 50,000 synthetic reservations: PASS

\- Database index verification: PASS

\- Two independent database connections: PASS

\- Reservation overlap protection: PASS

\- Concurrent reservation locking: PASS

\- Reservation acceptance after lock release: PASS



\## Database Performance



The synthetic database aggregation test completed

in 27.411 ms using an index scan.



\## Data Safety



Database concurrency testing was performed on

ChargeSpot-Restore-Test, not the production database.



Transactions were rolled back after testing.

Record counts remained unchanged:



\- Stations: 1

\- Chargers: 1

\- Reservations: 13

\- Charging sessions: 9

\- Profiles: 4



\## Test Evidence



\- S21-Scalability-Results.txt

\- S21-Concurrency-Results.txt



\## Limitations



Reporting tests used synthetic in-memory data.

Database performance testing used a temporary table.

Concurrent database connections were tested, but

multiple independent application backend instances

and full end-to-end load testing were not verified.



\## Conclusion



All executed scalability and concurrency tests passed

within the tested scope.

