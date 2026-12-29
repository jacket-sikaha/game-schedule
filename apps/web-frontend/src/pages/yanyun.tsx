import EventCalendar from '@/components/EventCalendar';
import type { CalendarActivity } from '@/components/EventCalendar/CalendarType';
import Loading from '@/components/Loading';
import RequestError from '@/components/RequestError';
import { BACKEND_URL } from '@/services/note';
import axios from 'axios';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useQuery } from 'react-query';

function Yanyun() {
  const [eventData, setEventData] = useState<CalendarActivity[]>();
  const { isFetching, isError, refetch } = useQuery({
    queryKey: ['yanyun'],
    queryFn: () => axios(`${BACKEND_URL}/yanyun`, { timeout: 15000 }),
    retry: false,
    onSuccess(data: any) {
      setEventData(
        data?.data?.data?.filter((item: CalendarActivity) =>
          Boolean(item.start_time)
        )
      );
    }
  });

  return (
    <>
      {isError ? (
        <RequestError onRetry={() => void refetch()} />
      ) : isFetching ? (
        <Loading />
      ) : (
        <EventCalendar
          {...{
            value: dayjs(),
            activity: eventData ?? []
          }}
        />
      )}
    </>
  );
}

export default Yanyun;
